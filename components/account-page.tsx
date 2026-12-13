'use client';

import { useEffect, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/contexts/auth-context';

// A sign-out or account switch in another tab can outlive the server-rendered page.
export function AccountPage({ ownerId, className, children }: {
  ownerId: string; className: string; children: ReactNode;
}) {
  const router = useRouter();
  const { user, loading } = useAuth();
  const viewerId = user?.id;
  const changed = !loading && viewerId !== ownerId;
  useEffect(() => {
    if (!changed) return;
    if (viewerId) router.refresh();
    else router.replace('/');
  }, [changed, viewerId, router]);

  if (changed) return null;
  return <div key={ownerId} className={className}>{children}</div>;
}
