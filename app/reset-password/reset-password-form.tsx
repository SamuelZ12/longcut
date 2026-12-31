'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import Link from 'next/link'
import { AlertCircle } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { BusyLabel, Button, buttonClass } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { errorMessage } from '@/lib/error-message'
import { recoveryLink, requestPasswordReset } from '@/lib/password-reset'
import { createClient, createRecoveryClient } from '@/lib/supabase/client'

type Step = 'checking' | 'request' | 'sent' | 'choose' | 'done'

const expired = 'This link has expired or was already used. Enter your email to get a new one.'

const headings: Record<Step, [string, string]> = {
  checking: ['Reset your password', 'Checking your link...'],
  request: ['Reset your password', 'Enter your email and we’ll send you a link to choose a new password.'],
  sent: ['Check your email', ''],
  choose: ['Choose a new password', ''],
  done: ['Password changed', 'You’re signed in with your new password.'],
}

export function ResetPasswordForm() {
  const [step, setStep] = useState<Step>('checking')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const opened = useRef(false)
  const [recovery] = useState(() => createRecoveryClient().auth)

  useEffect(() => {
    if (opened.current) return
    opened.current = true
    const { session, failed } = recoveryLink(window.location.href)
    // Don't leave the session in the address bar or the browser history.
    window.history.replaceState(null, '', window.location.pathname)
    async function open() {
      if (session) {
        const { data } = await recovery.setSession(session).catch(() => ({ data: { user: null } }))
        if (data.user) {
          setEmail(data.user.email ?? '')
          return setStep('choose')
        }
      }
      if (session || failed) setError(expired)
      setStep('request')
    }
    void open()
  }, [recovery])

  async function submit(event: FormEvent, run: () => Promise<Step>) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      setStep(await run())
    } catch (cause) {
      setError(errorMessage(cause, 'Something went wrong. Please try again.'))
    } finally {
      setBusy(false)
    }
  }

  async function send(): Promise<Step> {
    await requestPasswordReset(email)
    return 'sent'
  }

  async function save(): Promise<Step> {
    if (password !== confirmation) throw new Error('Passwords do not match')
    const { error } = await recovery.updateUser({ password })
    if (error?.name === 'AuthSessionMissingError') {
      setError(expired)
      return 'request'
    }
    if (error) throw error
    // Only now, so opening a link never changes who is signed in.
    const { data: { session } } = await recovery.getSession()
    if (session) await createClient().auth.setSession(session)
    return 'done'
  }

  const [title, description] = headings[step]
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">{title}</CardTitle>
        <CardDescription className="text-sm">
          {step === 'sent' && <>If there’s a LongCut account for <strong>{email}</strong>, a link is on its way. It works once. If nothing arrives in a few minutes, check your spam folder or try again.</>}
          {step === 'choose' && <>For <strong>{email}</strong></>}
          {description}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {error && (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {step === 'request' && (
          <form className="space-y-4" onSubmit={event => submit(event, send)}>
            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input id="email" type="email" autoComplete="email" required placeholder="you@example.com"
                value={email} onChange={event => setEmail(event.target.value)} disabled={busy} />
            </div>
            <Button type="submit" className="w-full" disabled={busy || !email.trim()}>
              <BusyLabel busy={busy} label="Sending...">Send reset link</BusyLabel>
            </Button>
          </form>
        )}
        {step === 'choose' && (
          <form className="space-y-4" onSubmit={event => submit(event, save)}>
            <input type="hidden" autoComplete="username" value={email} readOnly />
            <div className="space-y-2">
              <Label htmlFor="password">New password</Label>
              <Input id="password" type="password" autoComplete="new-password" required minLength={6} placeholder="At least 6 characters"
                value={password} onChange={event => setPassword(event.target.value)} disabled={busy} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="confirmation">Confirm new password</Label>
              <Input id="confirmation" type="password" autoComplete="new-password" required
                value={confirmation} onChange={event => setConfirmation(event.target.value)} disabled={busy} />
            </div>
            <Button type="submit" className="w-full" disabled={busy || password.length < 6 || !confirmation}>
              <BusyLabel busy={busy} label="Saving...">Save new password</BusyLabel>
            </Button>
          </form>
        )}
        {step === 'sent' && (
          <Button variant="outline" className="w-full" onClick={() => setStep('request')}>Try again</Button>
        )}
        {step === 'done' && <Link href="/" className={buttonClass({ className: 'w-full' })}>Continue to LongCut</Link>}
      </CardContent>
    </Card>
  )
}
