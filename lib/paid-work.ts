import 'server-only';
import { checked } from './supabase/result';
import { requestUser } from '@/lib/request-identity';
import { createClient } from '@/lib/supabase/server';
import { getGuestAccessState } from '@/lib/guest-usage';
import { canGenerateVideo } from '@/lib/subscription-manager';
import { rethrowUnavailable, dependencyUnavailable } from '@/lib/dependency-unavailable';

// Dependency readiness, not a new customer-credit policy. Endpoint-specific limits still apply.
export async function assertPaidDependencies(): Promise<void> {
  try {
    const client = await createClient();
    checked(await client.from('video_analyses').select('id').limit(1), 'video-cache');
    const user = await requestUser(client);
    if (user) {
      await canGenerateVideo(user.id, { client });
    } else {
      await getGuestAccessState();
    }
  } catch (error) {
    rethrowUnavailable(error);
    throw dependencyUnavailable('paid-preflight', error);
  }
}
