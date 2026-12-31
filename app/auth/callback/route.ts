import { createClient } from '@/lib/supabase/server'
import { resolveAppUrl } from '@/lib/utils'
import { NextResponse } from 'next/server'

// The email link confirms the address before it gets here. Signing in as well needs a secret that only
// the browser used to sign up has, so on a phone or in a mail app that second half fails.
const otherBrowser = ['validation_failed', 'bad_code_verifier', 'pkce_code_verifier_not_found']

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url)
  const home = resolveAppUrl(origin)
  const fail = (message: string) => NextResponse.redirect(`${home}?auth_error=${encodeURIComponent(message)}`)
  const error = searchParams.get('error')
  if (error) {
    if (searchParams.get('error_code') === 'otp_expired') {
      return NextResponse.redirect(`${home}?auth_status=link_expired`)
    }
    return fail(searchParams.get('error_description') || error)
  }

  const code = searchParams.get('code')
  if (code) {
    try {
      const { auth } = await createClient()
      const { error } = await auth.exchangeCodeForSession(code)
      if (error && otherBrowser.includes(error.code ?? '')) return NextResponse.redirect(`${home}?auth_status=sign_in`)
      if (error) return fail(error.message)
    } catch {
      return fail('Authentication failed')
    }
  }
  return NextResponse.redirect(home)
}
