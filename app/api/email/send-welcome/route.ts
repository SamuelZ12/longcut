import { checked } from '@/lib/supabase/result';
import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { createServiceRoleClient } from '@/lib/supabase/admin';
import { sendEmail } from '@/lib/email/send';
import { getWelcomeSubject, getWelcomeHtmlBody } from '@/lib/email/templates/welcome';
import { z } from 'zod';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const requestSchema = z.object({
  emailId: z.string().uuid(),
  userId: z.string().uuid(),
  email: z.string().email(),
  fullName: z.string().nullable().optional(),
});

export async function POST(req: NextRequest) {
  // Only the database queue has this key.
  const key = process.env.INTERNAL_API_KEY;
  if (!key || req.headers.get('X-Internal-API-Key') !== key) {
    return apiError(401, 'Unauthorized');
  }

  try {
    const parsed = requestSchema.safeParse(await req.json());
    if (!parsed.success) return apiError(400, 'Invalid request body', parsed.error.format());

    const { emailId, userId, email, fullName } = parsed.data;
    const client = createServiceRoleClient();
    // The queue treats HTTP 200 as final. Leave a database outage retryable.
    const { data: profile } = checked(await client.from('profiles').select('id, email').eq('id', userId).maybeSingle());
    if (profile?.email?.toLowerCase() !== email.toLowerCase()) {
      checked(await client.from('pending_welcome_emails').update({
        status: 'cancelled',
        last_error: 'No matching account at the queued address',
        updated_at: new Date().toISOString(),
      }).eq('id', emailId));
      return NextResponse.json({ success: false, reason: 'user_not_found' });
    }

    const { id } = await sendEmail({
      to: email, subject: getWelcomeSubject(), html: getWelcomeHtmlBody(fullName), idempotencyKey: `welcome/${emailId}`,
    });
    return NextResponse.json({ success: true, messageId: id });
  } catch {
    return apiError(500, 'Failed to send email');
  }
}
