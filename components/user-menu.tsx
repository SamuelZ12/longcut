'use client'

import { useEffect, useState } from 'react'
import { resolveWhileActive } from '@/lib/promise-utils'
import { fetchPlanResponse } from '@/lib/hooks/use-subscription'
import { useAuth } from '@/contexts/auth-context'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Settings, Video, LogOut, Loader2, NotebookPen } from 'lucide-react'
import Link from 'next/link'
import Image from 'next/image'
import { AuthModal } from '@/components/auth-modal'

const accountLinks = [
  { href: '/my-videos', label: 'Videos', Icon: Video },
  { href: '/all-notes', label: 'Notes', Icon: NotebookPen },
  { href: '/settings', label: 'Settings', Icon: Settings },
]

async function planLabel() {
  try {
    const response = await fetchPlanResponse()
    if (!response.ok) throw new Error(`Subscription status ${response.status}`)
    const plan = await response.json()
    return plan?.tier === 'pro' ? 'Manage Billing' : 'Upgrade Plan'
  } catch (error) {
    console.error('Error fetching subscription status', error)
    return 'Plans'
  }
}

export function UserMenu() {
  const { user, loading, signOut } = useAuth()
  const [authModalOpen, setAuthModalOpen] = useState(false)
  const [planActionLabel, setPlanActionLabel] = useState('Plans')

  useEffect(() => {
    if (!user) return setPlanActionLabel('Plans')
    return resolveWhileActive(planLabel(), 'Plans', setPlanActionLabel)
  }, [user])

  if (loading) {
    return (
      <Button variant="ghost" size="sm" disabled>
        <Loader2 className="h-4 w-4 animate-spin" />
      </Button>
    )
  }

  if (!user) {
    return (
      <>
        <Button
          size="sm"
          onClick={() => setAuthModalOpen(true)}
          className="h-8 rounded-full bg-black px-4 text-sm font-semibold text-white shadow-none hover:bg-black/90"
        >
          Sign In
        </Button>
        <AuthModal open={authModalOpen} onOpenChange={setAuthModalOpen} />
      </>
    )
  }

  const initials = user.email
    ?.split('@')[0]
    .split('.')
    .map(part => part[0])
    .join('')
    .toUpperCase()
    .slice(0, 2)

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" className="relative h-9 w-9 rounded-full">
          <Avatar className="h-9 w-9">
            <AvatarImage src={user.user_metadata?.avatar_url} alt={user.email || ''} />
            <AvatarFallback className="text-xs">{initials || 'U'}</AvatarFallback>
          </Avatar>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-56" align="end" forceMount>
        <DropdownMenuLabel className="font-normal">
          <div className="flex flex-col space-y-1">
            <p className="text-sm font-medium leading-none">Account</p>
            <p className="text-xs leading-none text-muted-foreground">{user.email}</p>
          </div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href="/pricing" className="cursor-pointer">
            <Image src="/Person_Star.svg" alt="" width={14} height={14} className="mr-2" />
            <span>{planActionLabel}</span>
          </Link>
        </DropdownMenuItem>
        {accountLinks.map(({ href, label, Icon }) => (
          <DropdownMenuItem key={href} asChild>
            <Link href={href} className="cursor-pointer">
              <Icon className="mr-2 h-4 w-4" />
              <span>{label}</span>
            </Link>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={signOut} className="cursor-pointer">
          <LogOut className="mr-2 h-4 w-4" />
          <span>Sign out</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
