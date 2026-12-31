'use client'

import { createContext, useContext, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { isAuthRetryableFetchError, type User } from '@supabase/supabase-js'
import { toast } from 'sonner'
import { clearCSRFToken } from '@/lib/csrf-client'

interface AuthContextType {
  user: User | null
  loading: boolean
  signOut: () => Promise<void>
}

const AuthContext = createContext<AuthContextType | undefined>(undefined)

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [auth] = useState(() => createClient().auth)
  const [user, setUser] = useState<User | null>()

  useEffect(() => {
    // Supabase delivers INITIAL_SESSION on subscription, including for guests.
    let revision = 0
    const { data: { subscription } } = auth.onAuthStateChange((_event, session) => {
      revision++
      setUser(session?.user ?? null)
    })

    let hiddenAt = Date.now()
    async function refreshOnReturn() {
      if (document.visibilityState === 'hidden') hiddenAt = Date.now()
      if (document.visibilityState !== 'visible' || Date.now() - hiddenAt <= 30_000) return

      const refresh = ++revision
      clearCSRFToken()
      try {
        const { data: { session }, error } = await auth.getSession()
        if (refresh !== revision) return
        if (error) {
          console.warn('Session refresh failed on tab return:', error.message)
          // A dropped connection is not a sign-out.
          if (!isAuthRetryableFetchError(error)) setUser(null)
        } else setUser(session?.user ?? null)
      } catch (error) {
        console.error('Unexpected error refreshing session:', error)
      }
    }

    document.addEventListener('visibilitychange', refreshOnReturn)
    return () => {
      revision++
      subscription.unsubscribe()
      document.removeEventListener('visibilitychange', refreshOnReturn)
    }
  }, [auth])

  const signOut = async () => {
    const report = (error: unknown) => console.error('Sign out error:', error)
    // Cookie cleanup and the browser's session can fail independently.
    const server = await fetch('/api/auth/signout', { method: 'POST' }).catch(report)
    const browser = await auth.signOut().catch(report)
    if (!server?.ok && (!browser || browser.error)) {
      toast.error('Failed to sign out. Please try again.')
      return
    }
    setUser(null)
    window.location.href = '/'
  }

  return (
    <AuthContext.Provider value={{ user: user ?? null, loading: user === undefined, signOut }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const context = useContext(AuthContext)
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider')
  }
  return context
}
