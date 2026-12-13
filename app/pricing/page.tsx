import { createClient } from '@/lib/supabase/server'
import PricingContent from './pricing-content'
import { getUserSubscriptionStatus } from '@/lib/subscription-manager'

export default async function PricingPage() {
  const supabase = await createClient()

  const {
    data: { user }
  } = await supabase.auth.getUser()

  const subscription = user && await getUserSubscriptionStatus(user.id, { client: supabase })

  return (
    <div className="container mx-auto max-w-5xl px-4 py-12 sm:py-16">
      <PricingContent
        ownerId={user?.id ?? null}
        tier={subscription?.tier ?? 'anonymous'}
        status={subscription?.status ?? null}
        cancelAtPeriodEnd={subscription?.cancelAtPeriodEnd ?? false}
      />
    </div>
  )
}
