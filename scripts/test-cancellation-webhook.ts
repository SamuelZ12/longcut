import { requireSubscriptionId } from './lib/subscription';
import { mapStripeSubscriptionToProfileUpdate } from '../lib/subscription-manager';

// Preview the webhook mapping without writing a fabricated plan to any database.
const id = requireSubscriptionId('test-cancellation-webhook');
const now = Math.floor(Date.now() / 1000);
const update = mapStripeSubscriptionToProfileUpdate({
  id, status: 'active', cancel_at_period_end: true,
  current_period_start: now - 86400, current_period_end: now + 29 * 86400,
});
if (!update.cancel_at_period_end) throw new Error('Expected a scheduled cancellation');
console.log('Cancellation preview (no database changes):', update);
