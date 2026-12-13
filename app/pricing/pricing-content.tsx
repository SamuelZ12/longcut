'use client'

import { useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import Image from 'next/image'
import { BusyLabel, Button } from '@/components/ui/button'
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ui/card'
import { useBillingAction } from '@/lib/hooks/use-billing-action'
import type { SubscriptionStatus, SubscriptionTier } from '@/lib/subscription-manager'
import { Infinity, Layers, Package2, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'

interface PricingContentProps {
  ownerId: string | null
  tier: SubscriptionTier | 'anonymous'
  status: SubscriptionStatus
  cancelAtPeriodEnd: boolean
}

const basic = {
  anonymous: {
    description: 'Create a free account to get started, or upgrade when you need more headroom.',
    variant: 'outline', label: 'Create free account', style: '',
  },
  free: {
    description: 'You’re currently on a free plan. Select any of the plans or top-up options that fits your needs.',
    variant: 'secondary', label: 'Current plan',
    style: 'cursor-not-allowed bg-[#e2e2e2]/80 text-foreground hover:bg-[#e2e2e2]/80',
  },
  pro: {
    description: 'You’re currently on Pro. Manage billing or top up your credits below.',
    variant: 'outline', label: 'Included with Pro',
    style: 'cursor-not-allowed bg-[#f0f0f0] text-foreground hover:bg-[#f0f0f0]',
  },
} as const

const annualPlan = {
  product: 'subscription_annual', price: '$8.33', terms: 'Billed annually, get 2 months free',
  label: 'text-muted-foreground/80', track: 'bg-[#007AFF]', thumb: 'translate-x-5',
} as const
const monthlyPlan = {
  product: 'subscription', price: '$9.99', terms: 'Cancel anytime',
  label: 'text-muted-foreground/50', track: 'bg-muted-foreground/30', thumb: 'translate-x-1',
} as const

const buttonStyle = 'w-full rounded-full h-[42px] text-[14px] font-semibold shadow-none'

function Plan({ header, features, children }: {
  header: ReactNode; features: [string, string | LucideIcon][]; children: ReactNode
}) {
  return (
    <Card
      className="relative flex w-full flex-col overflow-hidden rounded-[32px] border border-border/60 bg-background/80 !gap-2 !pt-4 !pb-2 backdrop-blur md:h-[420px] md:w-[298px]"
      style={{ boxShadow: '2px 11px 40.4px 0 rgba(0, 0, 0, 0.06)' }}
    >
      <CardHeader className="!px-4 !pt-0 !pb-1">{header}</CardHeader>
      <CardContent className="flex-1 px-8 pt-0 pb-4">
        <ul className="space-y-[10px] text-[12px] font-medium">
          {features.map(([feature, Icon]) => (
            <li key={feature} className="flex items-center gap-3">
              {typeof Icon === 'string'
                ? <Image src={Icon} alt="" width={16} height={16} className="h-4 w-4" />
                : <Icon className="h-4 w-4" />}
              <span>{feature}</span>
            </li>
          ))}
        </ul>
      </CardContent>
      <CardFooter className="mt-auto flex flex-col gap-2 px-4 pb-2 pt-0">{children}</CardFooter>
    </Card>
  )
}

export default function PricingContent({ ownerId, tier, status, cancelAtPeriodEnd }: PricingContentProps) {
  const router = useRouter()
  const [annual, setAnnual] = useState(true)
  const { pending, run, blocked } = useBillingAction('Unable to start checkout', 'Unable to open billing portal', ownerId)
  const signedIn = tier !== 'anonymous'
  const manage = tier === 'pro' && status !== 'canceled' && !cancelAtPeriodEnd
  const plan = annual ? annualPlan : monthlyPlan
  const action = manage
    ? { product: 'portal' as const, label: status === 'past_due' ? 'Update payment method' : 'Manage billing' }
    : { product: plan.product, label: 'Upgrade' }
  const signup = () => router.push('/?auth=signup')
  const select = signedIn ? run : signup
  const buyingCredits = pending === 'topup'
  const { description, variant, label, style } = basic[tier]

  return (
    <div className="space-y-12">
      <div className="space-y-3 text-center">
        <h1 className="text-[24px] font-bold">Plan</h1>
        <p className="mx-auto max-w-[494px] text-[14px] text-[#787878]">{description}</p>
      </div>
      <div className="mx-auto flex w-full flex-col items-center gap-[44px] md:flex-row md:items-start md:justify-center">
        <Plan
          header={
            <div className="rounded-[24px] bg-[#f7f7f7] px-4 pt-2 pb-4 text-left">
              <div className="flex flex-col">
                <p className="text-[16px] font-medium text-black mb-10">Basic</p>
                <h2 className="text-[32px] font-semibold mb-0">Free</h2>
                <p className="text-[11px] text-muted-foreground mt-0">Try LongCut for free, no card required</p>
              </div>
            </div>
          }
          features={[
            ['3 videos / month', '/Video_On_Video.svg'],
            ['AI highlight reels', '/enhance.svg'],
            ['Chat with transcripts', '/Pen_On_Doc.svg'],
            ['Save notes', '/Select_Text.svg'],
            ['Transcript translation', '/Languages.svg'],
          ]}
        >
          <Button onClick={signup} disabled={blocked || signedIn} variant={variant} size="lg" className={cn(buttonStyle, style)}>
            {label}
          </Button>
        </Plan>

        <Plan
          header={
            <div className="relative w-full rounded-[24px] bg-[linear-gradient(to_bottom_right,rgba(233,211,250,0.3),rgba(203,252,255,0.3),rgba(203,227,255,0.3))] pl-4 pr-2 pt-2 pb-4 text-left ring-1 ring-white/60 backdrop-blur-sm">
              <div className="flex flex-col">
                <div className="mb-10 flex items-center justify-between gap-3">
                  <p className="text-[16px] font-medium text-black">Pro</p>
                  <fieldset disabled={blocked || pending !== null}><BillingToggle plan={plan} onChange={setAnnual} /></fieldset>
                </div>
                <div className="flex items-baseline gap-2 whitespace-nowrap mb-0">
                  {annual && (
                    <span className="text-[20px] font-semibold text-muted-foreground line-through">{monthlyPlan.price}</span>
                  )}
                  <span className="text-[32px] font-semibold">{plan.price}</span>
                  <span className="text-[14px] text-muted-foreground">/ month</span>
                </div>
                <p className="text-[11px] text-muted-foreground whitespace-nowrap mt-0">
                  {plan.terms}
                </p>
              </div>
            </div>
          }
          features={[
            ['100 videos / month', '/Video_On_Video.svg'],
            ['Everything from basic', '/Creator_Rewards.svg'],
            ['Export transcripts', '/Arrow_In_Right.svg'],
          ]}
        >
          <Button onClick={() => select(action.product)} disabled={blocked || pending !== null} size="lg" className={buttonStyle}>
            <BusyLabel busy={pending !== null && !buyingCredits} label="Redirecting...">{action.label}</BusyLabel>
          </Button>
        </Plan>

        <Plan
          header={
            <div className="rounded-[24px] bg-gradient-to-br from-white to-blue-50 px-4 pt-2 pb-4 text-left border border-blue-50/40">
              <div className="flex flex-col">
                <div className="mb-10 flex items-center justify-between">
                  <p className="text-[16px] font-medium text-black">Top Up</p>
                </div>
                <div className="flex items-baseline gap-2 whitespace-nowrap mb-0">
                   <span className="text-[32px] font-semibold">$2.99</span>
                </div>
                <p className="text-[11px] text-muted-foreground mt-0">Pay as you go, one-time payment</p>
              </div>
            </div>
          }
          features={[
            ['20 videos per pack', Package2],
            ['Never expires', Infinity],
            ['Use alongside any plan', Layers],
          ]}
        >
          <Button
            onClick={() => select('topup')}
            disabled={blocked || pending !== null}
            variant="outline"
            size="lg"
            className={cn(buttonStyle, 'border-blue-100 hover:bg-blue-50/30', buyingCredits && 'opacity-80')}
          >
            <BusyLabel busy={buyingCredits} label="Processing...">Buy Credits</BusyLabel>
          </Button>
        </Plan>
      </div>
    </div>
  )
}

function BillingToggle({ plan, onChange }: {
  plan: typeof annualPlan | typeof monthlyPlan; onChange: (annual: boolean) => void
}) {
  const isAnnual = plan.product === 'subscription_annual'
  return (
    <div className="flex items-center gap-3 rounded-full bg-transparent px-3 py-1.5">
      <button
        type="button"
        onClick={() => onChange(true)}
        className={cn('text-[8px] font-medium transition uppercase', plan.label)}
        aria-pressed={isAnnual}
      >
        Annual
      </button>
      <button
        type="button"
        onClick={() => onChange(!isAnnual)}
        className={cn(
          'relative inline-flex h-5 w-10 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
          plan.track
        )}
        aria-label="Toggle annual billing"
        aria-pressed={isAnnual}
      >
        <span className="sr-only">Toggle annual billing</span>
        <span
          className={cn(
            'inline-block h-3.5 w-3.5 rounded-full bg-background shadow transition-transform',
            plan.thumb
          )}
        />
      </button>
    </div>
  )
}
