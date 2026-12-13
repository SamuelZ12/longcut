'use client'

import { csrfFetch } from '@/lib/csrf-client'

type PriceType = 'subscription' | 'subscription_annual' | 'topup'
type Currency = 'usd' | 'cny'

async function redirectToSession(kind: 'checkout' | 'portal', body: object, signal: AbortSignal) {
  const response = await csrfFetch.post(`/api/stripe/create-${kind}-session`, body, { signal })
  if (!response.ok) {
    const data = await response.json().catch(() => null)
    const portal = kind === 'portal'
    const fallback = portal ? 'Request failed' : 'Failed to create checkout session'
    throw new Error((portal && data?.message) || data?.error || fallback)
  }
  const { url } = await response.json()
  signal.throwIfAborted()
  window.location.href = url
}

export function startCheckout(priceType: PriceType, signal: AbortSignal, currency: Currency = 'usd') {
  return redirectToSession('checkout', { priceType, currency }, signal)
}

export function openBillingPortal(signal: AbortSignal) {
  return redirectToSession('portal', {}, signal)
}
