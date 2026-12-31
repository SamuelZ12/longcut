'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

// The open workspace shows the public address and marks its history entry, so refreshing
// or returning to that entry reopens it. Every other visit stays on the public page.
export function RestoreWorkspace({ videoId, path }: { videoId: string; path: string }) {
  const router = useRouter();
  useEffect(() => {
    if (window.history.state?.workspace === videoId) router.replace(path);
  }, [videoId, path, router]);
  return null;
}
