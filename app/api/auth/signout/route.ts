import { apiError } from '@/lib/api-error'
import { createClient } from '@/lib/supabase/server'
import { NextResponse } from 'next/server'
import { cookies } from 'next/headers'

export async function POST() {
  const supabase = await createClient()
  const { error } = await supabase.auth.signOut()
  if (error) return apiError(500, 'Failed to sign out')
  const response = NextResponse.json({ success: true })
  for (const { name } of (await cookies()).getAll()) {
    if (name.startsWith('sb-')) response.cookies.delete(name)
  }
  return response
}
