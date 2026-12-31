-- Clients can call only the functions the app calls as the signed-in user, and cannot
-- read the analytics views. Supabase grants both to anon and authenticated by default,
-- so internal functions and revenue figures were reachable with the public key.

-- Usage counts are private to the account, like the credit functions beside them.
-- The 2024 version returned other columns, which CREATE OR REPLACE cannot change.
DROP FUNCTION IF EXISTS public.get_usage_breakdown(uuid, timestamptz, timestamptz);
CREATE OR REPLACE FUNCTION public.get_usage_breakdown(p_user_id uuid, p_start timestamptz, p_end timestamptz)
RETURNS TABLE (subscription_tier text, counted integer, cached integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF COALESCE(auth.role(), '') <> 'service_role' AND p_user_id IS DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'Not allowed to read usage for another user' USING ERRCODE = '42501';
    END IF;
    RETURN QUERY
        SELECT g.subscription_tier,
            (COUNT(*) FILTER (WHERE g.counted_toward_limit))::integer,
            (COUNT(*) FILTER (WHERE NOT g.counted_toward_limit))::integer
        FROM public.video_generations g
        WHERE g.user_id = p_user_id AND g.created_at >= p_start AND g.created_at < p_end
        GROUP BY g.subscription_tier;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_image_usage_breakdown(p_user_id uuid, p_start timestamptz, p_end timestamptz)
RETURNS TABLE (subscription_tier text, counted integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF COALESCE(auth.role(), '') <> 'service_role' AND p_user_id IS DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'Not allowed to read usage for another user' USING ERRCODE = '42501';
    END IF;
    RETURN QUERY
        SELECT g.subscription_tier, (COUNT(*) FILTER (WHERE g.counted_toward_limit))::integer
        FROM public.image_generations g
        WHERE g.user_id = p_user_id AND g.created_at >= p_start AND g.created_at < p_end
        GROUP BY g.subscription_tier;
END;
$$;

-- Triggers and cron jobs keep working: neither needs a client grant.
DO $$
DECLARE
    v_function regprocedure;
BEGIN
    FOR v_function IN
        SELECT oid FROM pg_proc
        WHERE pronamespace = 'public'::regnamespace AND prokind = 'f'
          AND (has_function_privilege('anon', oid, 'EXECUTE') OR has_function_privilege('authenticated', oid, 'EXECUTE'))
    LOOP
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_function);
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_function);
    END LOOP;
END;
$$;

-- The four functions the app calls as the signed-in user. Each checks the caller.
GRANT EXECUTE ON FUNCTION
    public.get_usage_breakdown(uuid, timestamptz, timestamptz),
    public.get_image_usage_breakdown(uuid, timestamptz, timestamptz),
    public.consume_video_credit_atomically(uuid, text, text, text, integer, timestamptz, timestamptz, uuid, boolean),
    public.consume_image_credit_atomically(uuid, text, text, integer, timestamptz, timestamptz, uuid, boolean)
TO authenticated, service_role;

-- Row-level security does not apply to materialized views.
DO $$
DECLARE
    v_view regclass;
BEGIN
    FOR v_view IN
        SELECT oid FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'm'
    LOOP
        EXECUTE format('REVOKE ALL ON %s FROM PUBLIC, anon, authenticated', v_view);
    END LOOP;
END;
$$;
