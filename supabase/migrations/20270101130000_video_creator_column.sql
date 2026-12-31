-- Clients can read every video_analyses column except created_by, which is an account ID.
-- Apply after the deploy. Earlier code reads these rows with select('*'), which this refuses.
-- A column added later needs its own GRANT SELECT (name) before clients can read it.

DO $$
DECLARE
  readable text;
BEGIN
  SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) INTO readable
  FROM pg_attribute
  WHERE attrelid = 'public.video_analyses'::regclass AND attnum > 0 AND NOT attisdropped AND attname <> 'created_by';
  -- Revoking a table grant also revokes the same grant on its columns.
  REVOKE SELECT ON public.video_analyses FROM PUBLIC, anon, authenticated;
  EXECUTE format('GRANT SELECT (%s) ON public.video_analyses TO anon, authenticated', readable);
END $$;

-- Rollback (run this before rolling the app back to earlier code):
-- GRANT SELECT ON public.video_analyses TO anon, authenticated;
