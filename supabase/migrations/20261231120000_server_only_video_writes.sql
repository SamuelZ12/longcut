-- Only the server may write video_analyses. The table's old policies let anyone with the
-- public key insert or update any row, and both save functions trusted a caller-supplied user ID.
-- Deploy the code that saves through the service role before applying this.

DROP POLICY IF EXISTS "System can insert video analyses" ON public.video_analyses;
DROP POLICY IF EXISTS "System can update video analyses" ON public.video_analyses;
DROP POLICY IF EXISTS "Authenticated users can create video analyses" ON public.video_analyses;
DROP POLICY IF EXISTS "Authenticated users can insert video analyses" ON public.video_analyses;
DROP POLICY IF EXISTS "Authenticated users can update video analyses" ON public.video_analyses;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.video_analyses FROM PUBLIC, anon, authenticated;

-- A shared video keeps its saved analysis. Only the account that created it can replace it;
-- anyone else can supply what is missing.
CREATE OR REPLACE FUNCTION public.insert_video_analysis_server(
    p_youtube_id text,
    p_title text,
    p_author text,
    p_duration integer,
    p_thumbnail_url text,
    p_transcript jsonb,
    p_topics jsonb,
    p_summary jsonb DEFAULT NULL,
    p_suggested_questions jsonb DEFAULT NULL,
    p_model_used text DEFAULT NULL,
    p_user_id uuid DEFAULT NULL,
    p_language text DEFAULT NULL,
    p_available_languages jsonb DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_video_id uuid;
    v_is_owner boolean;
    v_no_highlights boolean;
BEGIN
    -- Two first saves can race, so let the unique video ID decide which one inserts.
    INSERT INTO public.video_analyses (
        youtube_id, title, author, duration, thumbnail_url,
        transcript, topics, summary, suggested_questions, model_used,
        language, available_languages, created_by
    ) VALUES (
        p_youtube_id, p_title, p_author, p_duration, p_thumbnail_url,
        p_transcript, p_topics, p_summary, p_suggested_questions, p_model_used,
        p_language, p_available_languages, p_user_id
    )
    ON CONFLICT DO NOTHING
    RETURNING id INTO v_video_id;

    IF v_video_id IS NULL THEN
        SELECT id, COALESCE(created_by = p_user_id, false), COALESCE(topics, '[]') = '[]'
        INTO v_video_id, v_is_owner, v_no_highlights
        FROM public.video_analyses
        WHERE youtube_id = p_youtube_id
        FOR UPDATE;

        -- Highlights point into the transcript, so the two are always replaced together.
        UPDATE public.video_analyses SET
            transcript = COALESCE(p_transcript, transcript),
            topics = COALESCE(p_topics, topics),
            summary = CASE WHEN v_is_owner THEN COALESCE(p_summary, summary)
                ELSE COALESCE(NULLIF(summary, '""'), p_summary) END,
            suggested_questions = CASE WHEN v_is_owner
                THEN COALESCE(p_suggested_questions, suggested_questions)
                ELSE COALESCE(NULLIF(suggested_questions, '[]'), p_suggested_questions) END,
            language = COALESCE(p_language, language),
            available_languages = COALESCE(p_available_languages, available_languages),
            updated_at = timezone('utc'::text, now())
        WHERE id = v_video_id AND (v_is_owner OR v_no_highlights);
    END IF;

    IF p_user_id IS NOT NULL THEN
        BEGIN
            INSERT INTO public.user_videos (user_id, video_id, accessed_at)
            VALUES (p_user_id, v_video_id, timezone('utc'::text, now()))
            ON CONFLICT (user_id, video_id) DO UPDATE SET
                accessed_at = timezone('utc'::text, now());
        EXCEPTION WHEN foreign_key_violation THEN
            RAISE WARNING 'user_videos FK failed for user % on video %, skipping link', p_user_id, v_video_id;
        END;
    END IF;

    RETURN v_video_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_video_analysis_secure(
    p_youtube_id text,
    p_user_id uuid,
    p_summary jsonb DEFAULT NULL,
    p_suggested_questions jsonb DEFAULT NULL
)
RETURNS TABLE (success boolean, video_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_video_id uuid;
    v_created_by uuid;
BEGIN
    SELECT id, created_by INTO v_video_id, v_created_by
    FROM public.video_analyses
    WHERE youtube_id = p_youtube_id
    FOR UPDATE;

    IF v_video_id IS NULL OR v_created_by <> p_user_id THEN
        RETURN QUERY SELECT false, v_video_id;
        RETURN;
    END IF;

    -- Without an owner, a signed-in viewer can only fill in what is missing.
    UPDATE public.video_analyses SET
        summary = CASE WHEN v_created_by IS NULL
            THEN COALESCE(NULLIF(summary, '""'), p_summary) ELSE COALESCE(p_summary, summary) END,
        suggested_questions = CASE WHEN v_created_by IS NULL
            THEN COALESCE(NULLIF(suggested_questions, '[]'), p_suggested_questions)
            ELSE COALESCE(p_suggested_questions, suggested_questions) END,
        updated_at = timezone('utc'::text, now())
    WHERE id = v_video_id AND (
        v_created_by IS NOT NULL
        OR (p_summary IS NOT NULL AND COALESCE(summary, '""') = '""')
        OR (p_suggested_questions IS NOT NULL AND COALESCE(suggested_questions, '[]') = '[]')
    );

    RETURN QUERY SELECT true, v_video_id;
END;
$$;

REVOKE ALL ON FUNCTION public.insert_video_analysis_server(
    text, text, text, integer, text, jsonb, jsonb, jsonb, jsonb, text, uuid, text, jsonb
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_video_analysis_secure(text, uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.insert_video_analysis_server(
    text, text, text, integer, text, jsonb, jsonb, jsonb, jsonb, text, uuid, text, jsonb
) TO service_role;
GRANT EXECUTE ON FUNCTION public.update_video_analysis_secure(text, uuid, jsonb, jsonb) TO service_role;
