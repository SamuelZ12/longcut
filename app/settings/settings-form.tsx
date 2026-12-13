'use client'

import { useEffect, useState, type ComponentProps, type ReactNode } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { fetchPlanResponse } from '@/lib/hooks/use-subscription'
import { awaitWithSignal, requestDeadline } from '@/lib/promise-utils'
import { useBillingAction } from '@/lib/hooks/use-billing-action'
import { UsageIndicator } from '@/components/usage-indicator'
import { BusyLabel, Button, buttonClass } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Separator } from '@/components/ui/separator'
import { Badge } from '@/components/ui/badge'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { AlertCircle, CreditCard, Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import type { User } from '@supabase/supabase-js'
import { csrfFetch, getCSRFToken } from '@/lib/csrf-client'
import { errorMessage } from '@/lib/error-message'
import { cn, formatCount } from '@/lib/utils'
import type { SubscriptionSummary } from '@/lib/subscription-manager'

interface SettingsFormProps {
  user: Pick<User, 'id' | 'email' | 'created_at'>
  initialName: string
  videoCount: number
  subscription: SubscriptionSummary
}

function Section({ title, description, children, spacing = 'pb-4' }: {
  title: string; description: string; children: ReactNode; spacing?: string
}) {
  return (
    <Card className="overflow-hidden">
      <CardHeader className={spacing}>
        <CardTitle className="text-xl">{title}</CardTitle>
        <CardDescription className="text-sm">{description}</CardDescription>
      </CardHeader>
      {children}
    </Card>
  )
}

function Field({ label, id, children, ...input }: ComponentProps<'input'> & { id: string; label: string }) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} {...input} />
      {children}
    </div>
  )
}

const planBadges = {
  pro: { variant: 'default', children: 'Pro Plan' },
  free: { variant: 'secondary', children: 'Free Plan' },
} as const

function formatStatus({ status, cancelAtPeriodEnd, period, nextBillingDate }: SubscriptionSummary) {
  if (cancelAtPeriodEnd) {
    const end = nextBillingDate ?? period.end
    if (!end || Number.isNaN(Date.parse(end))) return 'Scheduled to cancel'
    const date = new Date(end).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })
    return `Cancels on ${date}`
  }
  if (!status) return 'No subscription'
  return {
    active: 'Active', past_due: 'Past due', canceled: 'Canceled', incomplete: 'Incomplete', trialing: 'Trialing',
  }[status] ?? status
}

type Confirmation = {
  type?: string; pending?: boolean; status?: string; tier?: string; alreadyApplied?: boolean; updated?: boolean; creditsAdded?: number; totalCredits?: number | null
}
const welcome = 'Welcome to Pro! Your subscription is now active.'
const delayed = 'Payment processing is taking longer than expected. Please refresh the page in a moment.'

function topupMessage({ alreadyApplied, updated, creditsAdded = 0, totalCredits }: Confirmation) {
  if (alreadyApplied) return 'Top-Up credits already applied to your account.'
  if (!updated || creditsAdded <= 0) throw new Error(delayed)
  const total = typeof totalCredits === 'number'
    ? `You now have ${totalCredits} top-up credits available.`
    : 'Your credits are ready to use.'
  return `Added ${creditsAdded} Top-Up credits! ${total}`
}

async function readPlan(signal: AbortSignal): Promise<SubscriptionSummary | null> {
  const response = await fetchPlanResponse(signal)
  return response.ok ? response.json() : null
}

function active(plan: { tier?: string; status?: string | null } | null) {
  return plan?.tier === 'pro' && ['active', 'trialing'].includes(plan.status ?? '')
}

// Confirm this session. An existing Pro plan does not prove a new purchase settled.
async function confirmCheckout(sessionId: string, signal: AbortSignal) {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted()
    const response = await csrfFetch.post('/api/stripe/confirm-checkout', { sessionId }, { signal })
    const data: Confirmation = await response.json()
    signal.throwIfAborted()
    const pending = (response.status === 404 && data.status === 'subscription_pending') ||
      (response.ok && data.type === 'topup' && data.pending)
    if (!pending) {
      if (response.ok && data.type === 'topup') return { message: topupMessage(data), topup: true }
      if (response.ok && data.updated && data.type === 'subscription' && active({ status: 'active', ...data })) {
        return { message: welcome, topup: false }
      }
      throw new Error(delayed)
    }
    await awaitWithSignal(new Promise(resolve => setTimeout(resolve, Math.min(7000, 2000 * 2 ** attempt))), signal)
  }
}

function useCheckout(subscription: SubscriptionSummary) {
  const router = useRouter()
  const sessionId = useSearchParams().get('session_id')
  const [completed, setCompleted] = useState<string>()
  const [plan, setPlan] = useState(subscription)
  const confirming = !!sessionId && completed !== sessionId
  useEffect(() => setPlan(subscription), [subscription])

  useEffect(() => {
    if (!confirming) return
    let current = true
    let deadline: ReturnType<typeof requestDeadline> | undefined
    // Strict Mode discards the first mount before starting a confirmation.
    void Promise.resolve().then(async () => {
      if (!current) return
      deadline = requestDeadline(30_000)
      const { signal } = deadline
      toast.loading('Processing your payment...', { id: 'stripe-processing' })
      const receipt = await awaitWithSignal(confirmCheckout(sessionId, signal), signal).catch(() => null)
      const refreshed = receipt && await awaitWithSignal(readPlan(signal), signal).catch(() => null)
      if (!current) return
      deadline.close()
      deadline = undefined
      toast.dismiss('stripe-processing')
      setCompleted(sessionId)
      if (!receipt) return toast.error(delayed)
      if (refreshed && (receipt.topup || active(refreshed))) setPlan(refreshed)
      toast.success(receipt.message)
      window.history.replaceState({}, '', '/settings')
      router.refresh()
    })

    return () => {
      current = false
      if (deadline) toast.dismiss('stripe-processing')
      deadline?.close()
    }
  }, [confirming, sessionId, router])

  return { plan, confirming }
}

export default function SettingsForm({ user, initialName, videoCount, subscription }: SettingsFormProps) {
  const router = useRouter()
  const [supabase] = useState(createClient)
  const [fullName, setFullName] = useState(initialName)
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const { pending, run, blocked } = useBillingAction('Unexpected error starting checkout', 'Unexpected error opening billing portal', user.id)
  useEffect(() => { void getCSRFToken().catch(error => console.error('Failed to pre-fetch CSRF token:', error)) }, [])
  const { plan, confirming } = useCheckout(subscription)
  const pro = plan.tier === 'pro'
  const { isPastDue, cancelAtPeriodEnd } = plan
  const StatusIcon = isPastDue || cancelAtPeriodEnd ? AlertCircle : Sparkles
  const normalStatus = cancelAtPeriodEnd ? 'text-foreground' : 'text-muted-foreground'
  const statusClass = isPastDue ? 'text-amber-600 dark:text-amber-500' : normalStatus
  const buying = blocked || pending !== null || confirming
  const hasProfileChanges = fullName !== initialName

  async function save(write: () => PromiseLike<{ error: { message: string } | null; count?: number | null }>, onSuccess: () => void) {
    setLoading(true)
    try {
      const { error, count } = await write()
      if (error) return toast.error(error.message)
      if (count === 0) return toast.error('User profile not found')
      onSuccess()
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setLoading(false)
    }
  }

  function handleUpdateProfile() {
    return save(() => supabase.from('profiles')
      .update({ full_name: fullName, updated_at: new Date().toISOString() }, { count: 'exact' }).eq('id', user.id), () => {
      toast.success('Settings updated successfully!')
      router.refresh()
    })
  }

  function handleUpdatePassword() {
    if (newPassword !== confirmPassword) return toast.error('Passwords do not match')
    if (newPassword.length < 6) return toast.error('Password must be at least 6 characters')
    return save(() => supabase.auth.updateUser({ password: newPassword }), () => {
      toast.success('Password updated successfully!')
      const clearSubmitted = (current: string) => current === newPassword ? '' : current
      setNewPassword(clearSubmitted)
      setConfirmPassword(clearSubmitted)
    })
  }

  const subscriptionWarnings = [
    {
      show: isPastDue, variant: 'destructive' as const, title: 'Payment required',
      message: 'Your payment method failed. Update billing details to restore full access.',
    },
    {
      show: plan.willConsumeTopup, variant: 'default' as const, title: 'Top-Up credits in use',
      message: 'The next video generation will consume Top-Up credits.',
    },
  ].filter(warning => warning.show)

  const statsRows = [
    { label: 'Account created', value: new Date(user.created_at).toLocaleDateString() },
    { label: 'Videos saved', value: formatCount(videoCount, 'video') },
  ]

  return (
    <div className="space-y-6">
      <Section title="Subscription" spacing="pb-3"
        description="View your plan, usage, and manage billing preferences.">
        <CardContent className="space-y-4">
          <div className="flex items-center gap-3">
            <Badge {...planBadges[plan.tier]} />
            <span className={cn('text-sm flex items-center gap-1', statusClass)}>
              <StatusIcon className="h-4 w-4" />
              {formatStatus(plan)}
            </span>
          </div>

          <UsageIndicator usage={plan.usage} pastDue={isPastDue} />

          {subscriptionWarnings.length > 0 && (
            <div className="space-y-3">
              {subscriptionWarnings.map((warning, index) => (
                <Alert key={index} variant={warning.variant}>
                  <AlertCircle className="h-4 w-4" />
                  <AlertTitle>{warning.title}</AlertTitle>
                  <AlertDescription>{warning.message}</AlertDescription>
                </Alert>
              ))}
            </div>
          )}
        </CardContent>
        <CardFooter className="flex flex-wrap gap-3">
          {pro ? (
            <>
              <Button onClick={() => run('portal')} disabled={blocked || pending !== null}>
                <BusyLabel busy={pending === 'portal'} label="Opening portal...">
                  <CreditCard className="mr-2 h-4 w-4" />
                  Manage billing
                </BusyLabel>
              </Button>
              <Button variant="outline" onClick={() => run('topup')} disabled={buying || !plan.canPurchaseTopup}>
                <BusyLabel busy={pending === 'topup'} label="Redirecting...">Buy Top-Up (+20 credits)</BusyLabel>
              </Button>
            </>
          ) : (
            <>
              <Button onClick={() => run('subscription')} disabled={buying}>
                <BusyLabel busy={pending === 'subscription'} label="Redirecting...">Upgrade to Pro</BusyLabel>
              </Button>
              <Link data-slot="button" className={buttonClass({ variant: 'outline' })} href="/pricing">
                View pricing
              </Link>
            </>
          )}
        </CardFooter>
      </Section>

      <Section title="Profile information"
        description="Update your personal information and preferences.">
        <CardContent className="space-y-6">
          <Field id="email" label="Email" type="email" value={user.email} disabled className="bg-muted">
            <p className="text-xs text-muted-foreground">Email cannot be changed</p>
          </Field>
          <Field id="fullName" label="Full name" type="text" value={fullName}
            onChange={e => setFullName(e.target.value)} placeholder="Enter your full name" />
        </CardContent>
        <CardFooter className="flex justify-end">
          <Button onClick={handleUpdateProfile} disabled={loading || !hasProfileChanges} className="min-w-[140px]">
            <BusyLabel busy={loading} label="Saving...">Save changes</BusyLabel>
          </Button>
        </CardFooter>
      </Section>

      <Section title="Change password"
        description="Update your password to keep your account secure.">
        <CardContent className="space-y-4">
          <Field id="newPassword" label="New password" type="password" value={newPassword}
            onChange={e => setNewPassword(e.target.value)} placeholder="Enter new password" />
          <Field id="confirmPassword" label="Confirm new password" type="password" value={confirmPassword}
            onChange={e => setConfirmPassword(e.target.value)} placeholder="Confirm new password" />
        </CardContent>
        <CardFooter className="flex justify-end">
          <Button onClick={handleUpdatePassword} disabled={loading || !newPassword || !confirmPassword} className="min-w-[160px]">
            <BusyLabel busy={loading} label="Updating...">Update password</BusyLabel>
          </Button>
        </CardFooter>
      </Section>

      <Section title="Account statistics"
        description="Key usage metrics and account milestones.">
        <CardContent>
          <div className="space-y-3">
            {statsRows.map((row, index) => (
              <div key={row.label}>
                <div className="flex items-center justify-between py-2">
                  <span className="text-sm text-muted-foreground">{row.label}</span>
                  <span className="text-sm font-semibold">{row.value}</span>
                </div>
                {index < statsRows.length - 1 && (
                  <Separator className="bg-border/50" />
                )}
              </div>
            ))}
          </div>
        </CardContent>
      </Section>
    </div>
  )
}
