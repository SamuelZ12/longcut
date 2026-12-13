-- Apply before switching the application to the new RPC. Existing purchases
-- stay untouched. Their original currencies cannot be inferred safely.
ALTER TABLE public.topup_purchases ADD COLUMN IF NOT EXISTS currency text;

CREATE OR REPLACE FUNCTION public.apply_topup_purchase(
  p_user_id uuid, p_payment_intent_id text, p_credits integer, p_amount_paid integer, p_currency text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  balance integer;
  applied boolean;
BEGIN
  IF p_user_id IS NULL OR coalesce(btrim(p_payment_intent_id), '') = ''
      OR coalesce(p_credits, 0) <= 0 OR coalesce(p_amount_paid, -1) < 0
      OR coalesce(p_currency, '') !~ '^[a-z]{3}$' THEN
    RAISE EXCEPTION 'Invalid top-up purchase' USING ERRCODE = '22023';
  END IF;

  SELECT coalesce(topup_credits, 0) INTO STRICT balance
  FROM public.profiles WHERE id = p_user_id FOR UPDATE;

  INSERT INTO public.topup_purchases (user_id, stripe_payment_intent_id, credits_purchased, amount_paid, currency)
  VALUES (p_user_id, p_payment_intent_id, p_credits, p_amount_paid, p_currency)
  ON CONFLICT (stripe_payment_intent_id) DO NOTHING;
  applied := FOUND;
  IF applied THEN
    UPDATE public.profiles SET topup_credits = balance + p_credits
    WHERE id = p_user_id RETURNING topup_credits INTO STRICT balance;
  ELSIF NOT EXISTS (
    SELECT FROM public.topup_purchases WHERE stripe_payment_intent_id = p_payment_intent_id AND user_id = p_user_id
  ) THEN
    RAISE EXCEPTION 'Payment belongs to another account' USING ERRCODE = '23505';
  END IF;
  RETURN jsonb_build_object('applied', applied, 'balance', balance);
END;
$$;

REVOKE ALL ON FUNCTION public.apply_topup_purchase(uuid, text, integer, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_topup_purchase(uuid, text, integer, integer, text) TO service_role;
