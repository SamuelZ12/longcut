'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { shouldRestoreWorkspace } from '@/lib/video-session';

export function RestoreWorkspace({ videoId, path }: { videoId: string; path: string }) {
  const router = useRouter();
  useEffect(() => {
    if (shouldRestoreWorkspace(videoId)) router.replace(path);
  }, [videoId, path, router]);
  return null;
}
