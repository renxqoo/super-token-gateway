CREATE INDEX IF NOT EXISTS enterprise_membership_history_user_idx
  ON public.enterprise_membership_history (user_id);

CREATE INDEX IF NOT EXISTS enterprise_membership_history_org_idx
  ON public.enterprise_membership_history (org_id);
