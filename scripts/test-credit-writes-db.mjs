import { localPostgres } from './lib/local-postgres.mjs';
import { readFileSync, readdirSync } from 'node:fs';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

const { container, ready, close } = localPostgres('credit');
const args = ['exec', '-i', container, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-At'];
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const claims = (sub, role) => `SELECT set_config('request.jwt.claims', '${JSON.stringify(sub ? { sub, role } : { role })}', false);`;
const as = (sub, role) => `SET ROLE ${role}; ${claims(sub, role)}`;
function sql(text) { return execFileSync('docker', args, { input: text, encoding: 'utf8' }).trim().split('\n').at(-1); }
function rejected(text, pattern) {
  const result = spawnSync('docker', args, { input: text, encoding: 'utf8' });
  assert.notEqual(result.status, 0, `Expected rejection: ${text}`);
  assert.match(result.stderr, pattern);
}

try {
  await ready();
  // Supabase-like roles, auth helpers and default grants.
  sql(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    CREATE SCHEMA extensions; CREATE EXTENSION "uuid-ossp" WITH SCHEMA extensions; CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
    GRANT USAGE ON SCHEMA extensions TO PUBLIC;
    CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb, created_at timestamptz DEFAULT now());
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(auth.jwt()->>'sub', '')::uuid $$;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT nullif(auth.jwt()->>'role', '') $$;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
    ALTER DATABASE postgres SET search_path TO "$user", public, extensions;
  `);
  // Replay the history up to this fix. Some older files do not replay cleanly on a bare
  // cluster (pg_net, pg_cron, historical drift), so earlier statements are best effort;
  // the migration under test must apply cleanly.
  const dir = new URL('../supabase/migrations/', import.meta.url);
  const target = '20261125120000_server_only_credit_writes.sql';
  for (const file of readdirSync(dir).filter(name => name.endsWith('.sql') && name < target).sort()) {
    spawnSync('docker', args.map(value => value === 'ON_ERROR_STOP=1' ? 'ON_ERROR_STOP=0' : value), {
      input: readFileSync(new URL(file, dir), 'utf8').replace(/^CREATE EXTENSION IF NOT EXISTS "pg_net".*$/m, ''), encoding: 'utf8' });
  }
  sql(readFileSync(new URL(target, dir), 'utf8'));
  sql(readFileSync(new URL('20261212010000_atomic_topup_purchase.sql', dir), 'utf8'));
  sql(`INSERT INTO auth.users (id) VALUES ('${A}'), ('${B}');
    INSERT INTO public.profiles (id, topup_credits) VALUES ('${A}', 2), ('${B}', 0);`);

  // Clients cannot add top-up credits or change billing columns.
  for (const role of ['anon', 'authenticated']) {
    rejected(`${as(A, role)} SELECT public.increment_topup_credits('${A}', 100);`, /permission denied/);
  }
  for (const change of ['topup_credits = 999', "subscription_tier = 'premium'", "subscription_status = 'active'",
    "subscription_current_period_end = now() + interval '1 year'", 'cancel_at_period_end = true', "stripe_subscription_id = 'sub_x'"]) {
    rejected(`${as(A, 'authenticated')} UPDATE public.profiles SET ${change} WHERE id = '${A}';`, /Billing fields can only be changed by the server/);
  }
  // Profile edits the app makes with the session client still work.
  sql(`${as(A, 'authenticated')} UPDATE public.profiles SET full_name = 'A', updated_at = now() WHERE id = '${A}';`);
  sql(`${as(A, 'authenticated')} UPDATE public.profiles SET stripe_customer_id = 'cus_test' WHERE id = '${A}';`);
  assert.equal(sql(`SELECT full_name || ' ' || stripe_customer_id FROM public.profiles WHERE id = '${A}'`), 'A cus_test');

  // Credit RPCs only act on the caller's own account.
  const period = "now() - interval '1 day', now() + interval '1 day'";
  rejected(`${as(B, 'authenticated')} SELECT public.consume_topup_credit('${A}');`, /Not allowed to use credits for another user/);
  rejected(`${as(B, 'authenticated')} SELECT consume_video_credit_atomically('${A}', 'yt-b', 'user:b', 'pro', 0, ${period}, NULL, true);`, /Not allowed/);
  rejected(`${as(B, 'authenticated')} SELECT public.consume_image_credit_atomically('${A}', 'yt-b', 'pro', 5, ${period}, NULL, true);`, /Not allowed/);
  assert.equal(sql(`SELECT topup_credits FROM public.profiles WHERE id = '${A}'`), '2');
  assert.equal(sql(`${as(A, 'authenticated')} SELECT public.consume_topup_credit('${A}');`), 't');
  // Spending a top-up inside the SECURITY DEFINER function is still allowed.
  assert.match(sql(`${as(A, 'authenticated')} SELECT consume_video_credit_atomically('${A}', 'yt-a', 'user:a', 'pro', 0, ${period}, NULL, true);`), /"used_topup": true/);
  assert.match(sql(`${as(A, 'authenticated')} SELECT public.consume_image_credit_atomically('${A}', 'yt-a', 'pro', 5, ${period}, NULL, true);`), /"allowed": true/);
  assert.equal(sql(`SELECT topup_credits FROM public.profiles WHERE id = '${A}'`), '0');

  // The server (service role) keeps full control.
  sql(`${as(null, 'service_role')} SELECT public.increment_topup_credits('${A}', 5);`);
  assert.equal(sql(`${as(null, 'service_role')} SELECT public.consume_topup_credit('${A}');`), 't');
  sql(`${as(null, 'service_role')} UPDATE public.profiles SET subscription_tier = 'premium', subscription_status = 'active' WHERE id = '${B}';`);
  assert.equal(sql(`SELECT topup_credits || ' ' || (SELECT subscription_tier FROM public.profiles WHERE id = '${B}') FROM public.profiles WHERE id = '${A}'`), '4 premium');

  // The replaced upsert is no longer callable by clients.
  for (const role of ['anon', 'authenticated']) {
    rejected(`${as(A, role)} SELECT public.upsert_video_analysis_with_user_link('yt9', 't', 'a', 1, 'u', '[]', '[]', '{}', '[]', 'm', '${A}', 'en', '[]');`, /permission denied/);
  }

  // Session audit rows belong to the signed-in user, or to nobody.
  const audit = user => `INSERT INTO public.audit_logs (user_id, action, resource_type, ip_address, user_agent) VALUES (${user}, 'X', 'T', 'i', 'u');`;
  sql(`${as(A, 'authenticated')} ${audit(`'${A}'`)}`);
  sql(`${as(null, 'anon')} ${audit('NULL')}`);
  rejected(`${as(A, 'authenticated')} ${audit(`'${B}'`)}`, /row-level security/);
  rejected(`${as(null, 'anon')} ${audit(`'${B}'`)}`, /row-level security/);
  sql(`${as(null, 'service_role')} ${audit(`'${B}'`)}`);
  // A purchase and its increment commit together. Competing deliveries use separate connections.
  const grant = (id, key, amount = 20) => `SELECT public.apply_topup_purchase('${id}', '${key}', ${amount}, 149, 'usd');`;
  const server = as(null, 'service_role');
  for (const role of ['anon', 'authenticated']) {
    rejected(`${as(A, role)} ${grant(A, 'forbidden')}`, /permission denied/);
  }
  rejected(`${server} SELECT public.apply_topup_purchase('${A}', 'null-currency', 1, 149, NULL);`, /Invalid top-up/);
  const deliver = () => new Promise((resolve, reject) => {
    const child = execFile('docker', args, { timeout: 15000 }, (error, output) => {
      if (error) reject(error);
      else resolve(output);
    });
    child.stdin.end(`${server} ${grant(A, 'same-payment')}`);
  }).then(output => JSON.parse(output.trim().split('\n').at(-1)));
  const results = await Promise.all(Array.from({ length: 8 }, deliver));
  assert.equal(results.filter(result => result.applied).length, 1);
  assert.ok(results.every(result => result.balance === 24));
  assert.equal(sql("SELECT count(*) FROM public.topup_purchases WHERE stripe_payment_intent_id='same-payment'"), '1');
  assert.equal(sql("SELECT amount_paid || ' ' || currency FROM public.topup_purchases WHERE stripe_payment_intent_id='same-payment'"), '149 usd');
  rejected(`${server} ${grant(B, 'same-payment')}`, /another account/);
  rejected(`${server} ${grant(A, 'invalid-amount', 0)}`, /Invalid top-up/);
  // A constraint failure after recording the purchase must roll back both changes.
  sql(`ALTER TABLE public.profiles ADD CONSTRAINT test_cap CHECK (topup_credits <= 24)`);
  rejected(`${server} ${grant(A, 'retryable')}`, /test_cap/);
  assert.equal(sql("SELECT count(*) FROM public.topup_purchases WHERE stripe_payment_intent_id='retryable'"), '0');
  sql('ALTER TABLE public.profiles DROP CONSTRAINT test_cap');
  assert.deepEqual(JSON.parse(sql(`${server} ${grant(A, 'retryable')}`)), { applied: true, balance: 44 });
  const missing = '33333333-3333-4333-8333-333333333333';
  sql(`INSERT INTO auth.users (id) VALUES ('${missing}'); DELETE FROM public.profiles WHERE id='${missing}';`);
  rejected(`${server} ${grant(missing, 'missing-account')}`, /no rows|Profile not found/i);
  assert.equal(sql("SELECT count(*) FROM public.topup_purchases WHERE stripe_payment_intent_id='missing-account'"), '0');

  // Clients keep only the functions the app calls as the signed-in user.
  // Replay left the 2024 version, whose return type cannot be replaced. Production has the current one.
  sql('DROP FUNCTION public.get_usage_breakdown(uuid, timestamptz, timestamptz);');
  sql(readFileSync(new URL('20261231180000_server_only_functions_and_views.sql', dir), 'utf8'));
  const callable = role => sql(`SELECT coalesce(string_agg(proname, ',' ORDER BY proname), '') FROM pg_proc
    WHERE pronamespace = 'public'::regnamespace AND has_function_privilege('${role}', oid, 'EXECUTE')`);
  assert.equal(callable('anon'), '');
  assert.equal(callable('authenticated'),
    'consume_image_credit_atomically,consume_video_credit_atomically,get_image_usage_breakdown,get_usage_breakdown');
  for (const kind of ['get_usage_breakdown', 'get_image_usage_breakdown']) {
    assert.match(sql(`${as(A, 'authenticated')} SELECT * FROM public.${kind}('${A}', ${period});`), /pro/);
    assert.match(sql(`${as(null, 'service_role')} SELECT * FROM public.${kind}('${A}', ${period});`), /pro/);
    rejected(`${as(B, 'authenticated')} SELECT * FROM public.${kind}('${A}', ${period});`, /Not allowed to read usage/);
  }
  assert.match(sql(`${as(A, 'authenticated')} SELECT public.consume_video_credit_atomically('${A}', 'yt-c', 'user:a', 'pro', 9, ${period}, NULL, true);`), /"allowed": true/);
  // No client reads the analytics views; the server still can.
  const views = sql("SELECT string_agg(relname, ',') FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'm'").split(',');
  assert.ok(views.includes('revenue_metrics'));
  for (const view of views) {
    for (const role of ['anon', 'authenticated']) rejected(`${as(A, role)} SELECT 1 FROM public.${view};`, /permission denied/);
    sql(`${as(null, 'service_role')} SELECT count(*) FROM public.${view};`);
  }
  // Triggers still run for clients that cannot call their functions. Replay skips the signup one.
  sql('CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();');
  const signup = '44444444-4444-4444-8444-444444444444';
  sql(`GRANT INSERT ON auth.users TO authenticated; ${as(signup, 'authenticated')} INSERT INTO auth.users (id, email) VALUES ('${signup}', 's@example.com')`);
  assert.equal(sql(`SELECT count(*) FROM public.profiles WHERE id = '${signup}'`), '1');
  sql(`${as(A, 'authenticated')} UPDATE public.profiles SET full_name = 'B' WHERE id = '${A}';`);
  console.log('credit write checks passed');
} finally {
  close();
}
