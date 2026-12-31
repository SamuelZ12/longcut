import * as dotenv from 'dotenv';
import { sendEmail } from '../lib/email/send';
import { createServiceRoleClient } from '../lib/supabase/admin';
import { errorMessage } from '../lib/error-message';
import { monthlyUpdate } from '../lib/email/templates/monthly-update';

dotenv.config({ path: '.env.local' });

for (const key of ['RESEND_API_KEY', 'SUPABASE_SERVICE_ROLE_KEY']) {
  if (!process.env[key]) {
    console.error(`Error: ${key} is not set.`);
    process.exit(1);
  }
}

async function sendNewsletter() {
  const supabase = createServiceRoleClient();
  console.log('Starting newsletter distribution...');
  console.log('Fetching all subscribers...');

  // Finish reading every page before starting delivery. A failed read must not send a partial newsletter.
  type Profile = Parameters<typeof monthlyUpdate>[0];
  const profiles: Profile[] = [];
  const batchSize = 1000;
  for (let from = 0; ; from += batchSize) {
    const { data, error } = await supabase.from('profiles').select('email, unsubscribe_token')
      .eq('newsletter_subscribed', true).not('email', 'is', null)
      .order('id').range(from, from + batchSize - 1).overrideTypes<Profile[], { merge: false }>();
    if (error) {
      console.error('Failed to fetch profiles:', error);
      process.exit(1);
    }
    if (!data?.length) break;
    profiles.push(...data);
    console.log(`Fetched ${data.length} subscribers (total so far: ${profiles.length})...`);
    if (data.length !== batchSize) break;
  }

  if (!profiles.length) return console.log('No subscribers found.');
  console.log(`Found ${profiles.length} total subscribers.`);

  let successCount = 0;
  let errorCount = 0;

  for (const profile of profiles) {
    if (!profile.email) continue;

    try {
      await sendEmail(monthlyUpdate(profile));
      console.log(`[OK] Sent to ${profile.email}`);
      successCount++;
    } catch (error) {
      console.error(`[FAIL] Failed to send to ${profile.email}: ${errorMessage(error)}`);
      errorCount++;
    }

    // Resend allows 10 requests per second.
    await new Promise(resolve => setTimeout(resolve, 120));
  }

  console.log('-----------------------------------');
  console.log(`Finished.`);
  console.log(`Success: ${successCount}`);
  console.log(`Errors:  ${errorCount}`);
  if (errorCount) process.exitCode = 1;
}

sendNewsletter().catch(err => {
  console.error('Unexpected error:', err);
  process.exit(1);
});
