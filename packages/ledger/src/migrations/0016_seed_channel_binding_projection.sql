WITH bindings AS (
  SELECT id, provider_plugin_id, config_revision,
    (row_number() OVER (ORDER BY id) - 1) / 50 AS batch
  FROM public.channels
)
INSERT INTO public.outbox_events (event_id, kind, payload)
SELECT gen_random_uuid(), 'catalog.channel_bindings_changed',
  jsonb_build_object('bindings', jsonb_agg(to_jsonb(bindings) - 'batch' ORDER BY id))
FROM bindings
GROUP BY batch
ORDER BY batch;
