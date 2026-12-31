import { createRecoveryClient } from '@/lib/supabase/client'
import { resolveAppUrl } from '@/lib/utils'

export async function requestPasswordReset(email: string) {
  const { error } = await createRecoveryClient().auth.resetPasswordForEmail(email.trim(), {
    redirectTo: `${resolveAppUrl(window.location.origin)}/reset-password`,
  })
  // This limit only ever applies to an address with an account, so showing it would give that away.
  if (error && error.code !== 'over_email_send_rate_limit') throw error
}

// The emailed link puts the session, or what went wrong, after the # so no server sees it.
export function recoveryLink(url: string) {
  const { hash, search } = new URL(url)
  const params = new URLSearchParams(hash.slice(1))
  const access_token = params.get('access_token')
  const refresh_token = params.get('refresh_token')
  if (params.get('type') === 'recovery' && access_token && refresh_token) return { session: { access_token, refresh_token } }
  return { failed: params.has('error') || new URLSearchParams(search).has('error') }
}
