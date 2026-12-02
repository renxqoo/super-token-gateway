ALTER TABLE public.inference_request_logs
    ADD COLUMN api_key_id uuid,
    ADD COLUMN enterprise_member_id uuid;
