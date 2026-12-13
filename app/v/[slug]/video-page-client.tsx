"use client";

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

export function VideoPageClient({ videoId, slug }: { videoId: string; slug: string }) {
  const router = useRouter();

  useEffect(() => {
    const url = `/analyze/${videoId}?cached=true&slug=${encodeURIComponent(slug)}`;
    router.replace(url);
  }, [videoId, slug, router]);

  // Show a minimal loading state during redirect
  return (
    <div className="min-h-screen bg-white pt-12 pb-2">
      <div className="flex min-h-[calc(100vh-11rem)] items-center justify-center px-5">
        <div className="text-center">
          <div className="inline-block h-8 w-8 animate-spin rounded-full border-4 border-solid border-current border-r-transparent align-[-0.125em] motion-reduce:animate-[spin_1.5s_linear_infinite]" role="status">
            <span className="!absolute !-m-px !h-px !w-px !overflow-hidden !whitespace-nowrap !border-0 !p-0 ![clip:rect(0,0,0,0)]">
              Loading...
            </span>
          </div>
          <p className="mt-4 text-sm text-slate-600">Loading video analysis...</p>
        </div>
      </div>
    </div>
  );
}
