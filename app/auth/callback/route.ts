import { createClient } from '@/lib/supabase/server'
import { resolveAppUrl } from '@/lib/utils'
import { awaitWithSignal } from '@/lib/promise-utils'
import { checked } from '@/lib/supabase/result'
import { findVideoId, linkVideo } from '@/lib/video-cache'
import { saveVideoWithoutHighlights } from '@/lib/video-save-utils'
import { RETURN_COOKIE } from '@/lib/video-session'
import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'

// The email link confirms the address before it gets here. Signing in as well needs a secret that only
// the browser used to sign up has, so on a phone or in a mail app that second half fails.
const otherBrowser = ['validation_failed', 'bad_code_verifier', 'pkce_code_verifier_not_found']

async function addToLibrary(videoId: string) {
  const client = await createClient()
  const { data: { user } } = await client.auth.getUser()
  const id = user && (await findVideoId(client, videoId) ?? (await saveVideoWithoutHighlights(videoId)).id)
  if (id) checked(await linkVideo(client, user.id, id))
}

/** Back to the video this person signed in from, saved so that it opens with its captions. */
async function returnTo(home: string) {
  const videoId = (await cookies()).get(RETURN_COOKIE)?.value
  if (!videoId || !/^[\w-]{11}$/.test(videoId)) return NextResponse.redirect(home)
  // The page tries again if this fails, so sign-in never waits long for it.
  await awaitWithSignal(addToLibrary(videoId), AbortSignal.timeout(6_000))
    .catch(error => console.error('Video not saved at sign-in:', error instanceof Error ? error.name : 'database error'))
  const response = NextResponse.redirect(new URL(`/analyze/${videoId}`, home))
  response.cookies.delete(RETURN_COOKIE)
  return response
}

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
    return returnTo(home)
  }
  return NextResponse.redirect(home)
}
