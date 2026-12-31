import { localPostgres } from './lib/local-postgres.mjs';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

const { container, ready, close } = localPostgres('account-data');
const dir = new URL('../supabase/migrations/', import.meta.url);
const files = {
  columns: '20270101100000_profile_client_columns.sql',
  deletion: '20270101110000_account_deletion.sql',
  token: '20270101120000_unsubscribe_token.sql',
  creator: '20270101130000_video_creator_column.sql',
  credits: '20270102100000_server_only_credit_functions.sql',
};
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
function psql(text, stop = 1) {
  return spawnSync('docker', ['exec', '-i', container, 'psql', '-U', 'postgres', '-v', `ON_ERROR_STOP=${stop}`, '-qAt'], { input: text, encoding: 'utf8' });
}
function sql(text) {
  const result = psql(text);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim().split('\n').at(-1);
}
const as = (role, sub) => `SET ROLE ${role}; SELECT set_config('request.jwt.claims', '${JSON.stringify({ role, sub })}', false);`;
const viewer = as('authenticated', A);
function refused(text, pattern) {
  const result = psql(text);
  assert.notEqual(result.status, 0, `Expected a refusal: ${text}`);
  assert.match(result.stderr, pattern);
}
const migration = name => {
  const file = new URL(files[name], dir);
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
};
// Run what the file says to run, so the documented rollback is the tested one.
const rollback = name => migration(name).split(/^-- Rollback.*\n/m)[1]?.replace(/^-- ?/gm, '') ?? '';
const apply = name => { for (let i = 0; i < 2; i++) sql(migration(name) || 'SELECT 1'); };

let failures = 0;
function check(name, run) {
  try { run(); console.log(`ok   ${name}`); }
  catch (error) { failures++; console.log(`FAIL ${name}: ${error.message.split('\n')[0]}`); }
}

try {
  await ready();
  // Supabase-like roles, auth helpers and default grants, then the repo's history. Some older files
  // don't replay cleanly on a bare cluster, so those are best effort.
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
    ALTER DATABASE postgres SET search_path TO "$user", public, extensions;`);
  for (const file of readdirSync(dir).filter(name => name.endsWith('.sql') && name < files.columns).sort()) {
    const result = psql(readFileSync(new URL(file, dir), 'utf8').replace(/^CREATE EXTENSION IF NOT EXISTS "pg_net".*$/m, ''), 0);
    if (file > '20261125') assert.equal(result.stderr.match(/ERROR.*/)?.[0], undefined, file);
  }
  // Production's audit constraint never got the rule its migration asks for.
  sql(`ALTER TABLE audit_logs DROP CONSTRAINT audit_logs_user_id_fkey, ADD CONSTRAINT audit_logs_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);
    INSERT INTO auth.users (id, email) VALUES ('${A}', 'a@example.invalid'), ('${B}', 'b@example.invalid');
    INSERT INTO profiles (id, email, created_at) VALUES ('${A}', 'a@example.invalid', now() - interval '10 days'), ('${B}', 'b@example.invalid', now());
    INSERT INTO video_analyses (youtube_id, title, duration, transcript, topics, created_by) VALUES ('video', 'Title', 1, '[]', '[]', '${A}');
    INSERT INTO audit_logs (user_id, action, resource_type, ip_address, user_agent) VALUES ('${A}', 'X', 'T', 'i', 'u');
    INSERT INTO video_generations (user_id, identifier, youtube_id, subscription_tier) VALUES ('${A}', 'user:a', 'video', 'free');`);
  // What the code in production before this change does with these tables.
  const oldApp = () => {
    sql(`${viewer} UPDATE profiles SET full_name = 'A', updated_at = now() WHERE id = '${A}'`);
    sql(`${viewer} UPDATE profiles SET topic_generation_mode = 'fast', updated_at = now() WHERE id = '${A}'`);
    sql(`${viewer} UPDATE profiles SET stripe_customer_id = 'cus' WHERE id = '${A}'`);
    sql(`${as('service_role')} UPDATE profiles SET newsletter_subscribed = false WHERE id = '${A}'`);
    assert.match(sql(`${viewer} SELECT consume_video_credit_atomically('${A}', 'next', 'user:a', 'free', 100, now() - interval '1 day', now() + interval '1 day')`), /"allowed": true/);
    assert.match(sql(`${viewer} SELECT consume_image_credit_atomically('${A}', 'next', 'free', 100, now() - interval '1 day', now() + interval '1 day')`), /"allowed": true/);
  };
  const readAll = role => sql(`${as(role)} SELECT count(*) FROM (SELECT * FROM video_analyses) v`);

  apply('columns');
  check('a client cannot move the start of its own free month', () =>
    refused(`${viewer} UPDATE profiles SET created_at = now() WHERE id = '${A}'`, /can only be changed by the server/));
  check('a client cannot take over the address that grants are looked up by', () =>
    refused(`${viewer} UPDATE profiles SET email = 'b@example.invalid' WHERE id = '${A}'`, /can only be changed by the server/));
  for (const change of ['topup_credits = 9', "subscription_tier = 'pro'", "subscription_status = 'active'", "stripe_subscription_id = 'x'",
    'subscription_current_period_start = now()', 'subscription_current_period_end = now()', 'cancel_at_period_end = true', 'free_generations_used = 9']) {
    check(`a client cannot set ${change}`, () => refused(`${viewer} UPDATE profiles SET ${change} WHERE id = '${A}'`, /can only be changed by the server/));
  }
  check('a client cannot delete or add a profile', () => {
    refused(`${viewer} DELETE FROM profiles WHERE id = '${A}'`, /permission denied/);
    refused(`${viewer} INSERT INTO profiles (id, topup_credits) VALUES ('${A}', 9)`, /permission denied/);
  });
  check('a client cannot rewrite its own usage or purchases', () => {
    refused(`${viewer} UPDATE video_generations SET counted_toward_limit = false`, /permission denied/);
    refused(`${viewer} INSERT INTO image_generations (user_id, youtube_id, subscription_tier) VALUES ('${A}', 'x', 'pro')`, /permission denied/);
    refused(`${viewer} DELETE FROM topup_purchases`, /permission denied/);
  });
  check('the app and the server keep their own profile and usage writes', () => {
    oldApp();
    sql(`${as('service_role')} UPDATE profiles SET created_at = created_at, topup_credits = 5, subscription_tier = subscription_tier WHERE id = '${A}'`);
  });

  apply('token');
  check('every profile has its own unsubscribe token, readable only by its owner', () => {
    assert.equal(sql('SELECT count(DISTINCT unsubscribe_token) FROM profiles'), '2');
    const before = sql(`SELECT unsubscribe_token FROM profiles WHERE id = '${B}'`);
    apply('token');
    assert.equal(sql(`SELECT unsubscribe_token FROM profiles WHERE id = '${B}'`), before);
    assert.equal(sql(`${as('anon')} SELECT count(unsubscribe_token) FROM profiles`), '0');
    assert.equal(sql(`${viewer} SELECT count(unsubscribe_token) FROM profiles`), '1');
  });
  apply('deletion');
  check('code from before the deploy still works after the first three migrations', () => {
    oldApp();
    for (const role of ['anon', 'authenticated']) assert.equal(readAll(role), '1');
  });

  apply('creator');
  check('no client can read or filter by who created a video', () => {
    for (const role of ['anon', 'authenticated']) {
      refused(`${as(role, A)} SELECT created_by FROM video_analyses`, /permission denied/);
      refused(`${as(role, A)} SELECT id FROM video_analyses WHERE created_by = '${A}'`, /permission denied/);
      refused(`${as(role, A)} SELECT * FROM video_analyses`, /permission denied/);
    }
  });
  check('clients still read everything else, and the server reads all of it', () => {
    const columns = sql(`SELECT string_agg(column_name, ',') FROM information_schema.columns WHERE table_name = 'video_analyses' AND column_name <> 'created_by'`);
    for (const role of ['anon', 'authenticated']) assert.equal(sql(`${as(role)} SELECT count(*) FROM (SELECT ${columns} FROM video_analyses) v`), '1');
    assert.equal(sql(`${as('service_role')} SELECT created_by FROM video_analyses`), A);
    refused(`${viewer} UPDATE video_analyses SET title = 'x'`, /permission denied/);
  });

  // The code before and after this change calls the same functions, as the user and as the server.
  const period = "now() - interval '1 day', now() + interval '1 day'";
  const record = (who, user, video) => {
    sql(`${who} SELECT consume_video_credit_atomically('${user}', '${video}', 'user:x', 'free', 100, ${period})`);
    sql(`${who} SELECT consume_image_credit_atomically('${user}', '${video}', 'free', 100, ${period})`);
    for (const table of ['video_generations', 'image_generations']) {
      assert.equal(sql(`SELECT count(*) FROM ${table} WHERE user_id = '${user}' AND youtube_id = '${video}' AND counted_toward_limit`), '1');
    }
  };
  check('credits: the old and new code both work before the migration', () => {
    record(viewer, A, 'old-code');
    record(as('service_role'), B, 'new-code');
  });
  apply('credits');
  check('credits: only the server can record one after the migration', () => {
    for (const [role, id] of [['anon', undefined], ['authenticated', A]]) {
      refused(`${as(role, id)} SELECT consume_video_credit_atomically('${A}', 'client', 'user:x', 'free', 100, ${period})`, /permission denied/);
      refused(`${as(role, id)} SELECT consume_image_credit_atomically('${A}', 'client', 'free', 100, ${period})`, /permission denied/);
    }
    record(as('service_role'), A, 'after');
  });
  check('credits: people still read their own usage, and nobody else\'s', () => {
    for (const name of ['get_usage_breakdown', 'get_image_usage_breakdown']) {
      assert.match(sql(`${viewer} SELECT counted FROM ${name}('${A}', ${period})`), /^[1-9]/);
      refused(`${viewer} SELECT * FROM ${name}('${B}', ${period})`, /Not allowed to read usage/);
      refused(`${as('anon')} SELECT * FROM ${name}('${B}', ${period})`, /permission denied/);
    }
  });
  check('credits: the rollback lets the old code work again', () => {
    for (let i = 0; i < 2; i++) sql(rollback('credits'));
    record(viewer, A, 'rolled-back');
    refused(`${viewer} SELECT consume_video_credit_atomically('${B}', 'x', 'user:x', 'free', 100, ${period})`, /Not allowed to use credits/);
    apply('credits');
    refused(`${viewer} SELECT consume_video_credit_atomically('${A}', 'x', 'user:x', 'free', 100, ${period})`, /permission denied/);
  });

  check('an account that created a video can be deleted; its video and audit rows stay', () => {
    sql(`DELETE FROM auth.users WHERE id = '${A}'`);
    assert.equal(sql(`SELECT count(*) FROM profiles WHERE id = '${A}'`), '0');
    assert.equal(sql("SELECT count(*) FROM video_analyses WHERE youtube_id = 'video' AND created_by IS NULL"), '1');
    assert.equal(sql("SELECT count(*) FROM audit_logs WHERE action = 'X' AND user_id IS NULL"), '1');
  });

  check('each rollback runs, twice, and the migration applies again', () => {
    for (const name of ['creator', 'token', 'deletion', 'columns']) {
      assert.ok(rollback(name), `${name} documents a rollback`);
      for (let i = 0; i < 2; i++) sql(rollback(name));
    }
    assert.equal(readAll('anon'), '1');
    sql(`${as('authenticated', B)} UPDATE profiles SET created_at = now() WHERE id = '${B}'`);
    refused(`${as('authenticated', B)} UPDATE profiles SET topup_credits = 9 WHERE id = '${B}'`, /Billing fields/);
    for (const name of ['columns', 'deletion', 'token', 'creator']) apply(name);
    refused(`${as('authenticated', B)} UPDATE profiles SET created_at = now() WHERE id = '${B}'`, /changed by the server/);
    refused(`${as('anon')} SELECT created_by FROM video_analyses`, /permission denied/);
  });
  if (failures) { console.log(`${failures} failed`); process.exitCode = 1; }
  else console.log('account data checks passed');
} finally {
  close();
}
