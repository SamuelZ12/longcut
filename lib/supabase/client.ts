import { createBrowserClient } from '@supabase/ssr'
import { createClient as createPlainClient } from '@supabase/supabase-js'

function settings() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !key) throw new Error('Supabase client missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY')
  return [url.replace(/\/+$/, ''), key] as const
}

export function createClient() {
  return createBrowserClient(...settings())
}

// The browser client's emailed links only work in the browser that asked for them, because it keeps
// half of the secret. People often open a password reset on their phone, so this one keeps nothing.
export function createRecoveryClient() {
  return createPlainClient(...settings(), {
    auth: { flowType: 'implicit', persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: 'longcut-recovery' },
  })
}
