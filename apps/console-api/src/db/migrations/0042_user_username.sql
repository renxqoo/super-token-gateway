ALTER TABLE public.users
  ADD COLUMN username text;

ALTER TABLE public.users
  ADD CONSTRAINT users_username_not_blank CHECK (username IS NULL OR btrim(username) <> '');

CREATE UNIQUE INDEX users_username_lower_uniq
  ON public.users (lower(username))
  WHERE username IS NOT NULL;
