'use client'

import { errorMessage } from '@/lib/error-message';
import { useLayoutEffect, useRef, useState } from 'react'
import { useAuth } from '@/contexts/auth-context'
import { toast } from 'sonner'
import { startCheckout, openBillingPortal } from '@/lib/stripe-actions'

type BillingAction = Parameters<typeof startCheckout>[0] | 'portal'

export function useBillingAction(checkoutError: string, portalError: string) {
  const { user } = useAuth()
  const running = useRef<AbortController | null>(null)
  const [pending, setPending] = useState<BillingAction | null>(null)

  useLayoutEffect(() => {
    setPending(null)
    return () => {
      running.current?.abort()
      running.current = null
    }
  }, [user?.id])

  async function run(action: BillingAction) {
    if (running.current) return
    const { signal } = running.current = new AbortController()
    const task = action === 'portal'
      ? { start: () => openBillingPortal(signal), fallback: portalError }
      : { start: () => startCheckout(action, signal), fallback: checkoutError }
    setPending(action)
    try {
      await task.start()
    } catch (error) {
      if (!signal.aborted) toast.error(errorMessage(error, task.fallback))
    } finally {
      if (!signal.aborted) {
        running.current = null
        setPending(null)
      }
    }
  }

  return { pending, run }
}
