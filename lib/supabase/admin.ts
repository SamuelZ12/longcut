import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const cache = globalThis as typeof globalThis & { __supabaseServiceClient?: SupabaseClient };

// Trusted server operations only. This client bypasses row-level security.
export function createServiceRoleClient() {
  // The Worker receives the public URL at build time and the secret at runtime.
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url) throw new Error('NEXT_PUBLIC_SUPABASE_URL is not set');
  if (!key) throw new Error('SUPABASE_SERVICE_ROLE_KEY is not set');

  cache.__supabaseServiceClient ??= createClient(url, key, {
    auth: { persistSession: false },
    global: { headers: { 'X-Client-Info': 'longcut-service-role' } },
  });
  return cache.__supabaseServiceClient;
}
