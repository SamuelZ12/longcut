-- A first note or a guest's sign-in saves a video before it has highlights. Null topics keep it out of public lists.
-- The live table predates the migrations and required topics, so those saves failed there.
SET lock_timeout = '5s';
ALTER TABLE public.video_analyses ALTER COLUMN topics DROP NOT NULL;
RESET lock_timeout;

-- Rollback: first give the rows without highlights an empty list, then restore the rule.
-- UPDATE public.video_analyses SET topics = '[]'::jsonb WHERE topics IS NULL;
-- ALTER TABLE public.video_analyses ALTER COLUMN topics SET NOT NULL;
