'use client'

import { errorMessage } from '@/lib/error-message';
import { useLayoutEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { awaitWithSignal, requestDeadline } from '@/lib/promise-utils'
import { useAuth } from '@/contexts/auth-context'
import { toast } from 'sonner'
import { startCheckout, openBillingPortal } from '@/lib/stripe-actions'

type BillingAction = Parameters<typeof startCheckout>[0] | 'portal'

export function useBillingAction(checkoutError: string, portalError: string, ownerId: string | null) {
  const { user, loading } = useAuth()
  const viewerId = user?.id ?? null
  const changed = !loading && ownerId !== viewerId
  const blocked = loading || changed
  const router = useRouter()
  const running = useRef<AbortController | null>(null)
  const [pending, setPending] = useState<BillingAction | null>(null)

  useLayoutEffect(() => {
    setPending(null)
    if (changed) router.refresh()
    return () => {
      running.current?.abort()
      running.current = null
    }
  }, [viewerId, changed, router])

  async function run(action: BillingAction) {
    if (running.current || blocked) return
    const controller = new AbortController()
    running.current = controller
    const { signal, close } = requestDeadline(30_000, controller.signal)
    const task = action === 'portal'
      ? { start: () => openBillingPortal(signal), fallback: portalError }
      : { start: () => startCheckout(action, signal), fallback: checkoutError }
    setPending(action)
    try {
      await awaitWithSignal(task.start(), signal)
    } catch (error) {
      if (!controller.signal.aborted) toast.error(signal.aborted ? task.fallback : errorMessage(error, task.fallback))
    } finally {
      close()
      if (running.current === controller) {
        running.current = null
        setPending(null)
      }
    }
  }

  return { pending, run, blocked }
}
