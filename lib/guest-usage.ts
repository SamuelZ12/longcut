import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { randomUUID } from 'node:crypto'
import { guestUsage } from '@/lib/limiter-store'
import { ipHash, isUuidV4 } from '@/lib/request-identity'

const GUEST_TOKEN_COOKIE = 'tldw_guest_token'
const GUEST_USED_COOKIE = 'tldw_guest_analysis_used'
const COOKIE_MAX_AGE = 60 * 60 * 24 * 365 * 5 // 5 years

export type GuestAccessState = {
  token: string
  tokenNeedsSet: boolean
  used: boolean
  identifiers: string[]
}

export async function getGuestAccessState(): Promise<GuestAccessState> {
  const store = await cookies()
  const cookie = store.get(GUEST_TOKEN_COOKIE)?.value
  const tokenNeedsSet = !isUuidV4(cookie)
  const token = tokenNeedsSet ? randomUUID() : cookie.toLowerCase()
  const identifiers = [token, `ip:${await ipHash(32)}`]
  const used = store.get(GUEST_USED_COOKIE)?.value === '1' || await guestUsage(identifiers)
  return { token, tokenNeedsSet, used, identifiers }
}

export function setGuestCookies(
  response: NextResponse,
  state: GuestAccessState | null | undefined,
  options?: { markUsed?: boolean }
): void {
  if (!state) return
  const cookieConfig = {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: COOKIE_MAX_AGE
  }

  if (state.tokenNeedsSet) response.cookies.set(GUEST_TOKEN_COOKIE, state.token, cookieConfig)
  if (options?.markUsed) response.cookies.set(GUEST_USED_COOKIE, '1', cookieConfig)
}

export async function recordGuestUsage(state: GuestAccessState) {
  await guestUsage(state.identifiers, true)
}
