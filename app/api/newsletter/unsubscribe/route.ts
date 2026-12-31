import { z } from 'zod';
import { requestFields, apiError } from '@/lib/api-error';
import { requestUser } from '@/lib/request-identity';
import { createServiceRoleClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { NextResponse } from 'next/server';

const isUuid = (value: unknown) => z.uuid().safeParse(value).success;

export async function POST(request: Request) {
  try {
    const { token, userId } = await requestFields(request);
    if (!isUuid(token) && !isUuid(userId)) return apiError(400, 'Unsubscribe link is incomplete');

    const update = createServiceRoleClient().from('profiles').update({ newsletter_subscribed: false }, { count: 'exact' });
    if (isUuid(token)) {
      update.eq('unsubscribe_token', token);
    } else {
      // Newsletters sent before 2027 carry the account ID. Those were public, so having one proves nothing.
      const user = await requestUser(await createClient(), 'signed-in');
      if (user?.id !== userId) return apiError(403, 'Sign in to unsubscribe');
      update.eq('id', userId);
    }
    const { error, count } = await update;
    if (error) {
      console.error('Error updating profile:', error);
      return apiError(500, 'Failed to unsubscribe');
    }
    if (count === 0) return apiError(404, 'Unknown unsubscribe link');
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Unsubscribe error:', error);
    return apiError(500, 'Internal server error');
  }
}
