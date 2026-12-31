-- Signed-in people can change only the profile columns listed here. The trigger used to list
-- the protected ones instead, and missed created_at, which starts a free account's month, and
-- email, which the credit and Pro grant scripts look people up by.
-- Apply before or after the deploy. The app only writes the columns listed.

DO $$
BEGIN
  -- A generated column is still empty in a BEFORE trigger, so it would look like a change.
  IF EXISTS (SELECT FROM pg_attribute WHERE attrelid = 'public.profiles'::regclass AND attgenerated <> '' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'profiles has a generated column. Add it to client_columns below first.';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.protect_profile_billing_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  -- stripe_customer_id is safe to leave open: the server checks its owner with Stripe on every use.
  client_columns CONSTANT text[] := ARRAY[
    'full_name', 'avatar_url', 'topic_generation_mode', 'newsletter_subscribed', 'stripe_customer_id', 'updated_at'
  ];
BEGIN
  -- SECURITY INVOKER: current_user is the API role for direct client updates,
  -- and the function owner inside SECURITY DEFINER credit functions.
  IF current_user IN ('anon', 'authenticated')
      AND to_jsonb(NEW) - client_columns IS DISTINCT FROM to_jsonb(OLD) - client_columns THEN
    RAISE EXCEPTION 'Billing and account fields can only be changed by the server' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_profile_billing_columns ON public.profiles;
CREATE TRIGGER protect_profile_billing_columns
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_profile_billing_columns();

-- The sign-up trigger creates profiles. A client that could delete and re-add its own would skip the trigger above.
REVOKE INSERT, DELETE, TRUNCATE ON public.profiles FROM PUBLIC, anon, authenticated;

-- Usage and purchase rows are written by functions that run as their owner. Production has no client
-- policy on video_generations, but databases built from these migrations let people edit their own rows.
DROP POLICY IF EXISTS video_generations_insert_own ON public.video_generations;
DROP POLICY IF EXISTS video_generations_update_own ON public.video_generations;
DROP POLICY IF EXISTS image_generations_insert_own ON public.image_generations;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE
  ON public.video_generations, public.image_generations, public.topup_purchases
  FROM PUBLIC, anon, authenticated;

-- Rollback (the dropped policies are not restored, because nothing used them):
-- CREATE OR REPLACE FUNCTION public.protect_profile_billing_columns() RETURNS trigger
-- LANGUAGE plpgsql SET search_path = public AS $$
-- BEGIN
--   IF current_user IN ('anon', 'authenticated') AND (
--        NEW.topup_credits IS DISTINCT FROM OLD.topup_credits
--     OR NEW.subscription_tier IS DISTINCT FROM OLD.subscription_tier
--     OR NEW.subscription_status IS DISTINCT FROM OLD.subscription_status
--     OR NEW.stripe_subscription_id IS DISTINCT FROM OLD.stripe_subscription_id
--     OR NEW.subscription_current_period_start IS DISTINCT FROM OLD.subscription_current_period_start
--     OR NEW.subscription_current_period_end IS DISTINCT FROM OLD.subscription_current_period_end
--     OR NEW.cancel_at_period_end IS DISTINCT FROM OLD.cancel_at_period_end
--   ) THEN
--     RAISE EXCEPTION 'Billing fields can only be changed by the server' USING ERRCODE = '42501';
--   END IF;
--   RETURN NEW;
-- END;
-- $$;
-- GRANT INSERT, DELETE, TRUNCATE ON public.profiles TO anon, authenticated;
-- GRANT INSERT, UPDATE, DELETE, TRUNCATE
--   ON public.video_generations, public.image_generations, public.topup_purchases TO anon, authenticated;
