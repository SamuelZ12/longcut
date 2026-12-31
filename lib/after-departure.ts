import 'server-only';
import { after } from 'next/server';

/** Cloudflare drops a request's work once its visitor leaves. This keeps it alive long enough to settle. */
export function settleAfterDeparture(work: Promise<unknown>) {
  try {
    after(work.catch(() => {}));
  } catch { /* Outside a Next.js request, nothing cuts the work short. */ }
}
