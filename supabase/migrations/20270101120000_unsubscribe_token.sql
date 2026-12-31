-- Newsletter links carry this token instead of the account ID.
-- Apply before the deploy. The unsubscribe route and the newsletter script read it.

-- The default is evaluated per row, so existing profiles each get their own token.
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS unsubscribe_token uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX IF NOT EXISTS profiles_unsubscribe_token_key ON public.profiles (unsubscribe_token);

-- Rollback (links in newsletters sent since then stop working for good):
-- ALTER TABLE public.profiles DROP COLUMN IF EXISTS unsubscribe_token;
