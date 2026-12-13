import { createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'

export async function createClient() {
  const store = await cookies()
  return createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      getAll: () => store.getAll(),
      setAll(updates) {
        try {
          for (const { name, value, options } of updates) store.set(name, value, options)
        } catch {
          // Server Components have read-only cookies. Middleware refreshes the session.
        }
      },
    },
  })
}
