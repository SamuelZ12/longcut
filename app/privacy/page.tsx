import type { Metadata } from 'next'
import type { ReactNode } from 'react'

export const metadata: Metadata = {
  title: 'Privacy Policy | LongCut',
  description: 'What LongCut collects, who handles it, and how to get it deleted.',
}

const linkClass = 'font-medium text-[#3f3f3f] underline underline-offset-4'
const contact = <a className={linkClass} href="mailto:zara@longcut.ai">zara@longcut.ai</a>

const services = [
  ['Supabase', 'https://supabase.com/privacy', 'stores accounts and data.'],
  ['Cloudflare', 'https://www.cloudflare.com/privacypolicy/', 'runs the website.'],
  ['OpenAI', 'https://developers.openai.com/api/docs/guides/your-data', 'gets the video’s transcript and what you type to write highlights, summaries and answers.'],
  ['Google', 'https://policies.google.com/privacy', 'makes images, is a backup for OpenAI, and handles Google sign-in and the YouTube player.'],
  ['MiniMax', 'https://platform.minimax.io/protocol/privacy-policy', 'is a second backup for OpenAI.'],
  ['Supadata', 'https://supadata.ai/privacy', 'gets the video’s ID when YouTube won’t give us its captions.'],
  ['Stripe', 'https://stripe.com/privacy', 'takes payments. We never see your full card number.'],
  ['Resend', 'https://resend.com/legal/privacy-policy', 'sends our emails.'],
]

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="text-xl font-semibold tracking-tight text-[#3f3f3f]">{title}</h2>
      {children}
    </section>
  )
}

export default function PrivacyPage() {
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-8 px-4 pb-16 pt-24 text-base leading-relaxed text-[#3f3f3f] sm:px-6 lg:px-8">
      <header className="space-y-3">
        <h1 className="text-3xl font-bold tracking-tight text-[#3f3f3f]">Privacy Policy</h1>
        <p className="text-sm text-muted-foreground">Last updated: December 31, 2026</p>
        <p>We collect what we need to run LongCut. We don&apos;t sell your data or show ads.</p>
      </header>

      <Section title="What we collect">
        <ul className="list-disc space-y-2 pl-6">
          <li><strong>Account:</strong> your email, and your name and photo if you sign in with Google.</li>
          <li><strong>Activity:</strong> the videos you analyze, your notes, favorites and settings.</li>
          <li><strong>Billing:</strong> your plan and purchases.</li>
          <li><strong>Technical:</strong> your IP address and browser type, to prevent abuse.</li>
        </ul>
        <p>
          Your notes are private, and we don&apos;t save your chats. Video highlights and summaries are public, but
          they don&apos;t show who made them.
        </p>
      </Section>

      <Section title="Who handles it">
        <p>These companies process data for us, some of it outside your country:</p>
        <ul className="list-disc space-y-2 pl-6">
          {services.map(([name, href, job]) => (
            <li key={name}>
              <a className={linkClass} href={href} target="_blank" rel="noopener noreferrer">{name}</a> {job}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Emails">
        <p>
          New accounts get our newsletter, at most about once a month. Every issue has an unsubscribe link. We also
          send emails your account needs, such as password resets.
        </p>
      </Section>

      <Section title="Cookies">
        <p>
          We use cookies to keep you signed in, keep the site secure and count free videos. The YouTube player may set
          its own.
        </p>
      </Section>

      <Section title="Your data, your choice">
        <p>
          Email {contact} to get a copy of your data, correct it or delete your account. We&apos;ll do it within 30
          days, wherever you live. In the EU or UK, you can also complain to your data protection authority.
        </p>
        <p>
          We keep your data while you have an account. Deleting it removes your profile, notes and library. Public
          highlights stay, with no link to you. So do security logs, which can include an IP address, and payment
          records we&apos;re required to keep.
        </p>
        <p>
          We use your data to provide the service you asked for, and because we have a legitimate interest in
          preventing abuse and telling you about LongCut.
        </p>
      </Section>

      <Section title="Children">
        <p>LongCut isn&apos;t for children under 13. If a child gave us their data, tell us and we&apos;ll delete it.</p>
      </Section>

      <Section title="Changes and questions">
        <p>
          If we change something important, we&apos;ll email you or post a notice on the site. Questions? Write
          to {contact}.
        </p>
      </Section>
    </div>
  )
}
