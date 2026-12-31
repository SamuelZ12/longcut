import type { Metadata } from 'next'
import { ResetPasswordForm } from './reset-password-form'

export const metadata: Metadata = {
  title: 'Reset password | LongCut',
  robots: { index: false },
}

export default function ResetPasswordPage() {
  return (
    <div className="mx-auto w-full max-w-md px-4 pb-16 pt-24">
      <ResetPasswordForm />
    </div>
  )
}
