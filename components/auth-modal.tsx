'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { errorMessage } from '@/lib/error-message'
import { requestPasswordReset } from '@/lib/password-reset'
import { rememberRedirect, rememberReturn } from '@/lib/video-session'
import { resolveAppUrl } from '@/lib/utils'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { BusyLabel, Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Copy, AlertCircle, CheckCircle, Youtube } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { toast } from 'sonner'

interface AuthModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSuccess?: () => void
  trigger?: keyof typeof dialogs
  currentVideoId?: string | null
}

const defaultDialog = {
  title: 'Sign in to LongCut',
  description: 'Create an account or sign in to save your video analyses and access them anytime.',
  benefits: [],
}

const dialogs = {
  manual: defaultDialog,
  signup: defaultDialog,
  'save-video': defaultDialog,
  'generation-limit': {
    title: 'Sign up to continue',
    description: 'You\'ve used your free preview. Create a free account to unlock monthly credits.',
    benefits: [
      '3 video analyses every 30 days',
      'Save videos, notes, and highlights across devices',
      'Upgrade anytime for 100 videos/month + Top-Up credits',
    ],
  },
  'save-note': {
    title: 'Sign in to save notes',
    description: 'Capture key moments and keep your highlights in one place.',
    benefits: [
      'Save transcript snippets with one click',
      'Organize notes across every video',
      'Access your highlights from any device',
    ],
  },
}

const forms = [
  {
    id: 'signin', tab: 'Sign In', submit: 'Sign In', pending: 'Signing in...',
    minLength: 1, hint: undefined, footer: null,
  },
  {
    id: 'signup', tab: 'Sign Up', submit: 'Create Account', pending: 'Creating account...',
    minLength: 6, hint: 'At least 6 characters',
    footer: (
      <p className="text-xs text-muted-foreground text-center">
        By signing up, you agree to our Terms of Service and Privacy Policy
      </p>
    ),
  },
] as const

export function AuthModal({ open, onOpenChange, onSuccess, trigger = 'manual', currentVideoId }: AuthModalProps) {
  const router = useRouter()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const attempt = useRef(0)
  useEffect(() => () => { attempt.current++ }, [open])
  const [error, setError] = useState<string | null>(null)
  const [sent, setSent] = useState<'signup' | 'reset' | null>(null)
  const [isInApp, setIsInApp] = useState(false)
  const { title, description, benefits } = dialogs[trigger]

  useEffect(() => {
    // Google OAuth rejects sign-ins from embedded browsers.
    setIsInApp(/FBAN|FBAV|Instagram|Twitter|LinkedIn|MicroMessenger|WhatsApp|Line\/|Snapchat|WebView|wv\)/i.test(navigator.userAgent))
  }, [])

  function resetForm() {
    setLoading(false)
    setSent(null)
    setPassword('')
    setError(null)
  }

  async function handleCopyLink() {
    await navigator.clipboard.writeText(window.location.href)
    toast.success('Link copied! Paste it in Chrome, Safari, or Firefox.')
  }

  async function resetPassword() {
    if (!email.trim()) return setError('Enter your email above, then choose "Forgot password?" again.')
    const id = ++attempt.current
    setLoading(true)
    setError(null)
    const failure = await requestPasswordReset(email).then(() => null, cause => errorMessage(cause, 'Could not send the email'))
    if (attempt.current !== id) return
    setLoading(false)
    if (failure) setError(failure)
    else setSent('reset')
  }

  async function authenticate(method: 'google' | typeof forms[number]['id']) {
    const id = ++attempt.current
    setLoading(true)
    setError(null)
    if (currentVideoId && method !== 'signup') rememberRedirect('pendingVideoId', currentVideoId)
    if (method !== 'signin') rememberReturn(currentVideoId)

    let confirmEmail = false
    let error: { message: string } | null
    try {
      const { auth } = createClient()
      const redirectTo = `${resolveAppUrl(window.location.origin)}/auth/callback`
      const actions = {
        google: () => auth.signInWithOAuth({ provider: 'google', options: { redirectTo } }),
        signin: () => auth.signInWithPassword({ email, password }),
        signup: () => auth.signUp({ email, password, options: { emailRedirectTo: redirectTo } }),
      }
      const result = await actions[method]()
      error = result.error
      confirmEmail = !error && method === 'signup' && !('session' in result.data && result.data.session)
    } catch (cause) {
      error = { message: errorMessage(cause, 'Authentication failed') }
    }
    if (attempt.current !== id) return
    setLoading(false)
    if (confirmEmail) return setSent('signup')
    if (error) {
      setError(error.message)
      if (method === 'signin') toast.error(error.message)
      return
    }
    if (method !== 'google') {
      toast.success('Successfully signed in!')
      onSuccess?.()
      onOpenChange(false)
      // A reload would drop the captions and chat of a video that is not saved yet.
      router.refresh()
    }
  }

  if (sent) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent onOpenAutoFocus={resetForm} className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <CheckCircle className="h-5 w-5 text-green-500" />
              Check your email
            </DialogTitle>
            {/* Both messages are the same whether or not the address has an account. */}
            <DialogDescription className="pt-2">
              {sent === 'signup' ? (
                <>
                  If <strong>{email}</strong> is new to LongCut, we&apos;ve sent it a link to activate your account.
                  If it already has an account, no email will arrive. Sign in instead, or reset your password.
                </>
              ) : (
                <>
                  If there&apos;s a LongCut account for <strong>{email}</strong>, a link to choose a new password is on
                  its way. If nothing arrives in a few minutes, check your spam folder or try again.
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          {error && (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <Button onClick={() => onOpenChange(false)} className="w-full">
            Got it
          </Button>
          {sent === 'signup' && (
            <Button variant="outline" onClick={resetPassword} disabled={loading} className="w-full">
              <BusyLabel busy={loading} label="Sending...">Reset my password</BusyLabel>
            </Button>
          )}
        </DialogContent>
      </Dialog>
    )
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent onOpenAutoFocus={resetForm} className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Youtube className="h-5 w-5" />
            {title}
          </DialogTitle>
          <DialogDescription className="pt-2">
            {description}
          </DialogDescription>
        </DialogHeader>

        {benefits.length > 0 && (
          <div className="bg-muted/50 rounded-lg p-4 space-y-2">
            <p className="text-sm font-medium">What you get with a free account:</p>
            <ul className="text-sm text-muted-foreground space-y-1">
              {benefits.map((benefit, index) => (
                <li key={index} className="flex items-start gap-2">
                  <CheckCircle className="h-3 w-3 text-green-500 mt-0.5 shrink-0" />
                  <span>{benefit}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <Tabs defaultValue={trigger === 'signup' ? 'signup' : 'signin'} className="w-full">
          <TabsList className="grid w-full grid-cols-2">
            {forms.map(({ id, tab }) => <TabsTrigger key={id} value={id}>{tab}</TabsTrigger>)}
          </TabsList>

          {forms.map(({ id, submit, pending, minLength, hint, footer }) => (
            <TabsContent key={id} value={id} className="space-y-4">
              {isInApp && (
                <div className="bg-amber-50 border border-amber-200 rounded-lg p-3">
                  <p className="text-amber-800 text-sm">
                    <strong>Google sign-in won&apos;t work in this browser.</strong>
                    <br />
                    Please open this page in Chrome, Safari, or Firefox.
                  </p>
                  <Button
                    variant="outline"
                    size="sm"
                    className="mt-2"
                    onClick={handleCopyLink}
                  >
                    <Copy className="mr-2 h-3 w-3" />
                    Copy link
                  </Button>
                </div>
              )}

              <Button
                onClick={() => authenticate('google')}
                disabled={loading || isInApp}
                className="inline-flex h-10 justify-center items-center w-full bg-white border border-gray-200 text-gray-700 hover:bg-gray-50 shadow-sm"
              >
                <svg className="mr-2 h-5 w-5" viewBox="0 0 24 24">
                  <path
                    fill="#4285F4"
                    d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                  />
                </svg>
                Continue with Google
              </Button>

              <div className="relative">
                <div className="absolute inset-0 flex items-center">
                  <span className="w-full border-t" />
                </div>
                <div className="relative flex justify-center text-xs">
                  <span className="bg-background px-2 text-muted-foreground">or continue with email</span>
                </div>
              </div>

              <div className="space-y-3">
                <div className="space-y-2">
                  <Label htmlFor={`${id}-email`}>Email</Label>
                  <Input
                    id={`${id}-email`}
                    type="email"
                    placeholder="you@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    disabled={loading}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor={`${id}-password`}>Password</Label>
                  <Input
                    id={`${id}-password`}
                    type="password"
                    placeholder={hint}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    disabled={loading}
                  />
                </div>

                {id === 'signin' && (
                  <button type="button" onClick={resetPassword} disabled={loading}
                    className="text-sm text-muted-foreground underline-offset-4 hover:underline disabled:opacity-50">
                    Forgot password?
                  </button>
                )}

                {error && (
                  <Alert variant="destructive">
                    <AlertCircle className="h-4 w-4" />
                    <AlertDescription>{error}</AlertDescription>
                  </Alert>
                )}

                <Button
                  onClick={() => authenticate(id)}
                  disabled={loading || !email || password.length < minLength}
                  variant="outline"
                  className="inline-flex h-9 justify-center items-center w-full"
                >
                  <BusyLabel busy={loading} label={pending}>{submit}</BusyLabel>
                </Button>
                {footer}
              </div>
            </TabsContent>
          ))}
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}
