-- Deleting an account failed if it had been the first to analyse a video, or had audit rows.
-- Shared videos and audit rows stay, with the account cleared.
-- Apply before or after the deploy. No code depends on it.

ALTER TABLE public.video_analyses
  DROP CONSTRAINT IF EXISTS video_analyses_created_by_fkey,
  ADD CONSTRAINT video_analyses_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.audit_logs
  DROP CONSTRAINT IF EXISTS audit_logs_user_id_fkey,
  ADD CONSTRAINT audit_logs_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL;

-- Rollback (accounts already deleted stay deleted, and their rows stay without an owner):
-- ALTER TABLE public.video_analyses
--   DROP CONSTRAINT IF EXISTS video_analyses_created_by_fkey,
--   ADD CONSTRAINT video_analyses_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id);
-- ALTER TABLE public.audit_logs
--   DROP CONSTRAINT IF EXISTS audit_logs_user_id_fkey,
--   ADD CONSTRAINT audit_logs_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);
