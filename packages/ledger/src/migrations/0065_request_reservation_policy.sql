ALTER TABLE public.config_epoch
  ADD COLUMN request_reservation_policy jsonb,
  ADD CONSTRAINT config_epoch_request_reservation_policy_check
    CHECK (request_reservation_policy IS NULL OR jsonb_typeof(request_reservation_policy) = 'object');
