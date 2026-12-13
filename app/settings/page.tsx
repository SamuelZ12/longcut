import { AccountPage } from '@/components/account-page'
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { getSubscriptionSummary } from '@/lib/subscription-manager'
import SettingsForm from './settings-form'

// Force dynamic rendering to prevent caching of subscription status
export const dynamic = 'force-dynamic'
export const revalidate = 0

export default async function SettingsPage() {
  const supabase = await createClient()

  const {
    data: { user },
    error,
  } = await supabase.auth.getUser()

  if (error || !user) {
    redirect('/')
  }

  const [{ summary, fullName, createdAt }, { count }] = await Promise.all([
    getSubscriptionSummary(user.id, { client: supabase }),
    supabase.from('user_videos').select('*', { count: 'exact', head: true }).eq('user_id', user.id),
  ])

  return (
    <AccountPage ownerId={user.id} className="container mx-auto px-4 py-8 max-w-2xl">
      <h1 className="text-3xl font-bold mb-8">Settings</h1>
      <SettingsForm
        user={{ id: user.id, email: user.email, created_at: createdAt || user.created_at }}
        initialName={fullName}
        videoCount={count ?? 0}
        subscription={summary && { ...summary, periodStart: summary.period.start, periodEnd: summary.period.end }}
      />
    </AccountPage>
  )
}
