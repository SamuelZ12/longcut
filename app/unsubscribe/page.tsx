'use client';

import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { AuthModal } from '@/components/auth-modal';

function UnsubscribeContent() {
  const searchParams = useSearchParams();
  const userId = searchParams.get('uid');
  const token = searchParams.get('token');
  const [status, setStatus] = useState<'loading' | 'success' | 'signin' | 'error'>('loading');
  const [signingIn, setSigningIn] = useState(false);
  const [signIns, setSignIns] = useState(0);

  useEffect(() => {
    if (!token && !userId) {
      setStatus('error');
      return;
    }

    const unsubscribe = async () => {
      try {
        const response = await fetch('/api/newsletter/unsubscribe', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(token ? { token } : { userId }),
        });

        if (response.ok) {
          setStatus('success');
        } else {
          setStatus(response.status === 403 ? 'signin' : 'error');
        }
      } catch (error) {
        console.error('Failed to unsubscribe:', error);
        setStatus('error');
      }
    };

    unsubscribe();
    // An older link works once its account is signed in, so signing in asks again.
  }, [token, userId, signIns]);

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-zinc-900 px-4">
      <div className="max-w-md w-full space-y-8 p-8 bg-white dark:bg-zinc-800 rounded-lg shadow-lg">
        <div className="text-center">
          {status === 'loading' && (
            <>
              <h2 className="text-2xl font-bold text-gray-900 dark:text-white mb-4">
                Unsubscribing...
              </h2>
              <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-indigo-600 mx-auto"></div>
            </>
          )}

          {status === 'success' && (
            <>
              <h2 className="text-2xl font-bold text-gray-900 dark:text-white mb-4">
                Unsubscribed Successfully
              </h2>
              <p className="text-gray-600 dark:text-gray-300 mb-8">
                You have been removed from our newsletter list. You won&apos;t receive any more monthly updates.
              </p>
              <Link
                href="/"
                className="inline-flex items-center justify-center px-5 py-3 border border-transparent text-base font-medium rounded-md text-white bg-indigo-600 hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500"
              >
                Return to Home
              </Link>
            </>
          )}

          {status === 'signin' && (
            <>
              <h2 className="text-2xl font-bold text-gray-900 dark:text-white mb-4">
                Sign in to unsubscribe
              </h2>
              <p className="text-gray-600 dark:text-gray-300 mb-8">
                This link is from an older email, so we need to check it&apos;s you. Sign in to the account
                that received it. If you use Google, open the link again once you&apos;re signed in. Or write to{' '}
                <a href="mailto:zara@longcut.ai" className="text-indigo-600 hover:text-indigo-500 font-medium">zara@longcut.ai</a>{' '}
                and we&apos;ll do it for you.
              </p>
              <button
                type="button"
                onClick={() => setSigningIn(true)}
                className="inline-flex items-center justify-center px-5 py-3 border border-transparent text-base font-medium rounded-md text-white bg-indigo-600 hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500"
              >
                Sign in
              </button>
              <AuthModal open={signingIn} onOpenChange={setSigningIn} onSuccess={() => setSignIns(count => count + 1)} />
            </>
          )}

          {status === 'error' && (
            <>
              <h2 className="text-2xl font-bold text-gray-900 dark:text-white mb-4">
                Something went wrong
              </h2>
              <p className="text-gray-600 dark:text-gray-300 mb-8">
                We couldn&apos;t process your unsubscribe request. Please try again or contact support if the problem persists.
              </p>
              <Link
                href="/"
                className="text-indigo-600 hover:text-indigo-500 font-medium"
              >
                Return to Home
              </Link>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default function UnsubscribePage() {
  return (
    <Suspense fallback={
      <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-zinc-900">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-indigo-600"></div>
      </div>
    }>
      <UnsubscribeContent />
    </Suspense>
  );
}
