CREATE OR REPLACE FUNCTION public.record_conversation_metering() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  attempt jsonb := NEW.supplier_holds->-1;
  auth jsonb := attempt->'usage_authorization';
  pilot jsonb := auth->'conversation_v1';
  changed jsonb;
  instant timestamptz := clock_timestamp();
BEGIN
  IF TG_OP='INSERT' OR (NEW.state='HELD' AND OLD.supplier_holds->-1->>'attempt_id' IS DISTINCT FROM attempt->>'attempt_id') THEN
    IF TG_OP='UPDATE' AND ((OLD.supplier_holds->-1->'usage_authorization'->'conversation_v1' IS NULL) <> (pilot IS NULL)) THEN
      RAISE EXCEPTION USING ERRCODE='PGR01', MESSAGE='Cannot change the customer contract on failover';
    END IF;
    IF pilot IS NOT NULL AND (
      NEW.operation <> 'chat' OR NEW.enterprise_member_id IS NOT NULL OR NEW.credit_atoms <> 0
      OR auth->>'cache_evidence' IS DISTINCT FROM 'required'
      OR NOT EXISTS (SELECT FROM public.wallets WHERE id=NEW.wallet_id AND currency<>'PTS' AND credit_limit_atoms=0)
      OR 3 <> (SELECT count(*) FROM public.inference_risk_limits
        WHERE mode='ENFORCE' AND currency=attempt->>'currency'
          AND ((scope='PLATFORM' AND scope_id='*')
            OR (scope='BILLING_ACCOUNT' AND scope_id=NEW.billing_account_id::text)
            OR (scope='SUPPLIER' AND scope_id=attempt->>'account_id')))
    ) THEN
      RAISE EXCEPTION USING ERRCODE='PGR01', MESSAGE='Conversation settlement pilot requires prepaid funding and enforced risk coverage';
    END IF;
    RETURN NEW;
  END IF;
  IF auth->>'cache_evidence' IS DISTINCT FROM 'required' THEN RETURN NEW; END IF;
  IF NEW.state='UNKNOWN' AND OLD.state='HELD' AND pilot IS NOT NULL THEN
    NEW.customer_deadline_at := (CASE WHEN NEW.reconciliation_reason='hold_expired' THEN NEW.expires_at ELSE instant END) + interval '24 hours';
  END IF;
  IF NEW.state='SETTLED' AND OLD.state='UNKNOWN' AND
    (OLD.delivery_confirmation_due_at IS NOT NULL OR OLD.customer_deadline_at <= instant) THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Customer authorization unavailable';
  END IF;
  IF NEW.state IS NOT DISTINCT FROM OLD.state AND NEW.delivery_write IS NOT DISTINCT FROM OLD.delivery_write
    AND NEW.delivery_review IS NOT DISTINCT FROM OLD.delivery_review AND NEW.held_atoms=OLD.held_atoms
    AND NEW.supplier_holds=OLD.supplier_holds AND NEW.customer_overrun_atoms IS NOT DISTINCT FROM OLD.customer_overrun_atoms
    THEN RETURN NEW; END IF;
  NEW.metering_sequence := OLD.metering_sequence+1;
  IF NEW.delivery_write IS DISTINCT FROM OLD.delivery_write THEN
    IF NEW.delivery_write->>'write_result'='pending' THEN
      IF pilot IS NULL OR OLD.delivery_write IS NOT NULL OR NEW.delivery_review IS NOT NULL
        OR NEW.state NOT IN ('UNKNOWN','SETTLED') OR NEW.delivery_write->>'attempt_id' IS DISTINCT FROM attempt->>'attempt_id'
        THEN RAISE EXCEPTION 'Unexpected delivery registration'; END IF;
      NEW.delivery_confirmation_due_at := instant+interval '15 minutes';
      NEW.delivery_write := NEW.delivery_write || jsonb_build_object('pending_sequence',NEW.metering_sequence,
        'transport',pilot->>'transport','due_at',NEW.delivery_confirmation_due_at,'original_held_atoms',NEW.held_atoms::text);
    ELSIF OLD.delivery_confirmation_due_at IS NOT NULL THEN
      IF instant >= OLD.delivery_confirmation_due_at THEN
        NEW.delivery_write := OLD.delivery_write || '{"write_result":"unconfirmed"}';
      END IF;
      NEW.delivery_confirmation_due_at := NULL;
      IF NEW.delivery_write->>'write_result' IN ('unconfirmed','failed') THEN
        NEW.delivery_review := COALESCE(OLD.delivery_review,'{"reason":"UNCONFIRMED"}'::jsonb);
      END IF;
    END IF;
  END IF;
  IF NEW.supplier_holds IS DISTINCT FROM OLD.supplier_holds THEN
    SELECT COALESCE(jsonb_agg(entry ORDER BY ordinal), '[]'::jsonb)
      INTO changed
      FROM jsonb_array_elements(NEW.supplier_holds) WITH ORDINALITY AS s(entry, ordinal)
      WHERE entry IS DISTINCT FROM OLD.supplier_holds->(ordinal::int-1);
    IF jsonb_array_length(changed)=1 THEN
      attempt := changed->0;
      auth := attempt->'usage_authorization';
    END IF;
  END IF;
  INSERT INTO public.billing_metering_decisions(request_id,sequence,attempt_id,recorded_at,decision)
    VALUES (NEW.request_id,NEW.metering_sequence,(attempt->>'attempt_id')::uuid,instant,
      jsonb_strip_nulls(jsonb_build_object('policy',auth,'state',NEW.state,
        'supplier_changes',CASE WHEN jsonb_array_length(changed)>1 THEN
          (SELECT jsonb_agg(jsonb_build_object('attempt_id',a->>'attempt_id','state',a->>'state',
            'cost_version_id',a->>'cost_version_id')) FROM jsonb_array_elements(changed) AS a) END,'reason',NEW.reconciliation_reason,
        'authorized_atoms',NEW.held_atoms::text,'customer_overrun_atoms',NEW.customer_overrun_atoms::text,
        'customer_deadline_at',NEW.customer_deadline_at,'delivery',NEW.delivery_write,
        'delivery_review',NEW.delivery_review,'supplier_state',attempt->>'state',
        'customer_price_version_id',attempt->>'customer_price_version_id','cost_version_id',attempt->>'cost_version_id')));
  RETURN NEW;
END
$$;
