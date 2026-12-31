-- Credits are recorded by the server only.
-- Apply after the deploy. Earlier code calls both functions as the signed-in user, which this refuses.
-- The two usage functions stay callable: each returns only the caller's own numbers.

GRANT EXECUTE ON FUNCTION
  public.consume_video_credit_atomically(uuid, text, text, text, integer, timestamptz, timestamptz, uuid, boolean),
  public.consume_image_credit_atomically(uuid, text, text, integer, timestamptz, timestamptz, uuid, boolean)
TO service_role;

REVOKE EXECUTE ON FUNCTION
  public.consume_video_credit_atomically(uuid, text, text, text, integer, timestamptz, timestamptz, uuid, boolean),
  public.consume_image_credit_atomically(uuid, text, text, integer, timestamptz, timestamptz, uuid, boolean)
FROM PUBLIC, anon, authenticated;

-- Rollback (run this before rolling the app back to earlier code):
-- GRANT EXECUTE ON FUNCTION
--   public.consume_video_credit_atomically(uuid, text, text, text, integer, timestamptz, timestamptz, uuid, boolean),
--   public.consume_image_credit_atomically(uuid, text, text, integer, timestamptz, timestamptz, uuid, boolean)
-- TO authenticated;
