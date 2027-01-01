import { localPostgres } from './lib/local-postgres.mjs';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

const { container, ready, close } = localPostgres('private');
function run(sql, role = 'postgres') {
  const result = spawnSync('docker', ['exec', '-i', container, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt'],
    { input: `SET ROLE ${role};\n${sql}`, encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : `ERROR ${result.stderr}`;
}
const ok = (sql, role) => { const out = run(sql, role); assert.ok(!out.startsWith('ERROR'), out); return out; };
const make = name => ok(`CREATE TABLE ${name}_table(id serial PRIMARY KEY, secret text);
  CREATE FUNCTION ${name}_function() RETURNS text LANGUAGE sql SECURITY DEFINER AS $$ SELECT 'secret' $$;
  CREATE MATERIALIZED VIEW ${name}_view AS SELECT 1 AS revenue;`);
const uses = name => [`SELECT ${name}_function()`, `SELECT * FROM ${name}_table`, `SELECT * FROM ${name}_view`, `SELECT nextval('${name}_table_id_seq')`,
  `INSERT INTO ${name}_table(secret) VALUES ('x')`];

try {
  await ready();
  // What Supabase sets up in a new project.
  ok(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;`);
  make('old');
  for (const sql of uses('old')) ok(sql, 'anon');

  ok(readFileSync(new URL('../supabase/migrations/20270103100000_private_by_default.sql', import.meta.url), 'utf8'));
  make('fresh');
  for (const sql of uses('fresh')) {
    for (const role of ['anon', 'authenticated']) assert.match(run(sql, role), /permission denied/, `${role}: ${sql}`);
    ok(sql, 'service_role');
  }
  for (const sql of uses('old')) ok(sql, 'authenticated');
  ok('GRANT EXECUTE ON FUNCTION fresh_function() TO authenticated;');
  ok('SELECT fresh_function()', 'authenticated');
  console.log('PASS: new tables, views and functions are closed to clients until a migration opens them.');
} finally { close(); }
