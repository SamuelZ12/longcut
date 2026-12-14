-- The sitemap reads the newest analyses by updated_at. Without an index this is a
-- full scan of video_analyses, which hit the anon role's 3 s statement timeout on a
-- cold cache and made /sitemap.xml return 500.
create index if not exists idx_video_analyses_updated_at
  on public.video_analyses (updated_at desc);
