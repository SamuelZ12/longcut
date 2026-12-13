import { z } from 'zod';
import { requestFields, apiError } from '@/lib/api-error';
import { createServiceRoleClient } from '@/lib/supabase/admin';
import { NextResponse } from 'next/server';

export async function POST(request: Request) {
  try {
    const { userId } = await requestFields(request);
    if (!z.uuid().safeParse(userId).success) return apiError(400, 'User ID is required');

    const { error } = await createServiceRoleClient().from('profiles')
      .update({ newsletter_subscribed: false }).eq('id', userId);
    if (error) {
      console.error('Error updating profile:', error);
      return apiError(500, 'Failed to unsubscribe');
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Unsubscribe error:', error);
    return apiError(500, 'Internal server error');
  }
}
