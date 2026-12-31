import * as dotenv from 'dotenv';
import { sendEmail } from '../lib/email/send';
import { errorMessage } from '../lib/error-message';
import { monthlyUpdate } from '../lib/email/templates/monthly-update';

dotenv.config({ path: '.env.local' });

async function sendTestNewsletter() {
  console.log('Sending test newsletter...');

  const testEmail = 'zhangsamuel12@gmail.com';

  try {
    const result = await sendEmail(monthlyUpdate({ email: testEmail, unsubscribe_token: 'test' }));
    console.log(`✓ Test email sent successfully to ${testEmail}`);
    console.log(`Message ID: ${result.id}`);
  } catch (error) {
    console.error(`✗ Failed to send test email: ${errorMessage(error)}`);
    process.exit(1);
  }
}

sendTestNewsletter().catch(err => {
  console.error('Unexpected error:', err);
  process.exit(1);
});
