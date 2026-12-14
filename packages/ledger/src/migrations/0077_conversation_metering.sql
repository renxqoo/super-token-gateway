ALTER TABLE public.billing_holds
  ADD COLUMN metering_sequence integer NOT NULL DEFAULT 0,
  ADD COLUMN delivery_write jsonb,
  ADD COLUMN delivery_confirmation_due_at timestamptz,
  ADD COLUMN customer_deadline_at timestamptz,
  ADD COLUMN customer_overrun_atoms numeric(38,0) CHECK (customer_overrun_atoms >= 0);

CREATE INDEX billing_delivery_confirmation_idx ON public.billing_holds(delivery_confirmation_due_at,request_id)
  WHERE delivery_confirmation_due_at IS NOT NULL;
CREATE INDEX billing_customer_deadline_idx ON public.billing_holds(customer_deadline_at,request_id)
  WHERE customer_deadline_at IS NOT NULL AND state='UNKNOWN';

CREATE TABLE public.billing_metering_decisions (
  request_id uuid NOT NULL,
  sequence integer NOT NULL CHECK (sequence > 0),
  attempt_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decision jsonb NOT NULL,
  PRIMARY KEY (request_id, sequence)
);

CREATE FUNCTION public.record_conversation_metering() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  attempt jsonb := NEW.supplier_holds->-1;
  auth jsonb := attempt->'usage_authorization';
  pilot jsonb := auth->'conversation_v1';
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
  INSERT INTO public.billing_metering_decisions(request_id,sequence,attempt_id,recorded_at,decision)
    VALUES (NEW.request_id,NEW.metering_sequence,(attempt->>'attempt_id')::uuid,instant,
      jsonb_strip_nulls(jsonb_build_object('policy',auth,'state',NEW.state,'reason',NEW.reconciliation_reason,
        'authorized_atoms',NEW.held_atoms::text,'customer_overrun_atoms',NEW.customer_overrun_atoms::text,
        'customer_deadline_at',NEW.customer_deadline_at,'delivery',NEW.delivery_write,
        'delivery_review',NEW.delivery_review,'supplier_state',attempt->>'state',
        'customer_price_version_id',attempt->>'customer_price_version_id','cost_version_id',attempt->>'cost_version_id')));
  RETURN NEW;
END
$$;

CREATE TRIGGER record_conversation_metering BEFORE INSERT OR UPDATE OF state,supplier_holds,delivery_write,delivery_review,held_atoms,customer_overrun_atoms
ON public.billing_holds FOR EACH ROW EXECUTE FUNCTION public.record_conversation_metering();
REVOKE ALL ON FUNCTION public.record_conversation_metering() FROM PUBLIC;

DO $$
BEGIN
  IF to_regrole('stg_data') IS NOT NULL THEN GRANT UPDATE (delivery_write) ON public.billing_holds TO stg_data; END IF;
  IF to_regrole('stg_worker') IS NOT NULL THEN GRANT UPDATE (delivery_write) ON public.billing_holds TO stg_worker; END IF;
  IF to_regrole('stg_data') IS NOT NULL THEN GRANT UPDATE (customer_overrun_atoms) ON public.billing_holds TO stg_data; END IF;
  IF to_regrole('stg_worker') IS NOT NULL THEN GRANT UPDATE (customer_overrun_atoms) ON public.billing_holds TO stg_worker; END IF;
  IF to_regrole('stg_control') IS NOT NULL THEN GRANT UPDATE (customer_overrun_atoms) ON public.billing_holds TO stg_control; END IF;
  IF to_regrole('stg_control') IS NOT NULL THEN GRANT SELECT ON public.billing_metering_decisions TO stg_control; END IF;
  IF to_regrole('stg_audit') IS NOT NULL THEN GRANT SELECT ON public.billing_metering_decisions TO stg_audit; END IF;
END $$;

CREATE TABLE public.billing_metering_operations (
  request_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  actor text NOT NULL,
  action text NOT NULL,
  evidence_ref text NOT NULL,
  expected_sequence integer NOT NULL,
  scope text,
  payload jsonb NOT NULL,
  result text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(request_id,operation_id)
);

CREATE FUNCTION public.record_conversation_receipt() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  seq integer;
BEGIN
  IF TG_OP='UPDATE' AND NEW.customer_usage IS NOT DISTINCT FROM OLD.customer_usage
    AND NEW.state=OLD.state AND NEW.result IS NOT DISTINCT FROM OLD.result THEN RETURN NULL; END IF;
  UPDATE public.billing_holds SET metering_sequence=metering_sequence+1
    WHERE request_id=NEW.request_id AND supplier_holds->-1->'usage_authorization' ? 'conversation_v1'
    RETURNING metering_sequence INTO seq;
  IF FOUND THEN
    INSERT INTO public.billing_metering_decisions(request_id,sequence,attempt_id,decision)
      VALUES(NEW.request_id,seq,NEW.attempt_id,jsonb_build_object('receipt',NEW.evidence_ref,
        'verdict',NEW.verdict,'state',NEW.state,'result',NEW.result,'usage',NEW.customer_usage,
        'supplier_cost_atoms',NEW.supplier_cost_atoms::text));
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER record_conversation_receipt AFTER INSERT OR UPDATE OF customer_usage,state,result
ON public.billing_reconciliation_receipts FOR EACH ROW EXECUTE FUNCTION public.record_conversation_receipt();
REVOKE ALL ON FUNCTION public.record_conversation_receipt() FROM PUBLIC;

DO $$
BEGIN
  IF to_regrole('stg_data') IS NOT NULL THEN GRANT SELECT (request_id) ON public.billing_reconciliation_receipts TO stg_data; END IF;
  IF to_regrole('stg_control') IS NOT NULL THEN GRANT SELECT, INSERT ON public.billing_metering_operations TO stg_control; END IF;
  IF to_regrole('stg_audit') IS NOT NULL THEN GRANT SELECT ON public.billing_metering_operations TO stg_audit; END IF;
END $$;
