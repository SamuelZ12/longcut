import { localPostgres } from './lib/local-postgres.mjs';
import { readFileSync } from 'node:fs';
import { execFile, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';

const { container, ready, close } = localPostgres('video-writes');
function run(sql, role = 'postgres') {
  const result = spawnSync('docker', ['exec', '-i', container, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt'],
    { input: `SET ROLE ${role};\n${sql}`, encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : `ERROR ${result.stderr}`;
}
const start = async (sql, role) => {
  const args = ['exec', container, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt', '-c', `SET ROLE ${role}`, '-c', sql];
  return (await promisify(execFile)('docker', args)).stdout;
};
const ok = (sql, role) => { const out = run(sql, role); assert.ok(!out.startsWith('ERROR'), out); return out; };
const denied = (sql, role) => assert.match(run(sql, role), /permission denied/, `${role}: ${sql}`);

const owner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const save = (id, words, user) => `SELECT insert_video_analysis_server('${id}', 'Title', 'Author', 10, null,
  '[{"text":"${words}"}]', '[{"title":"${words}"}]', p_user_id => ${user ? `'${user}'` : 'null'});`;
const update = (id, user, text) => `SELECT success FROM update_video_analysis_secure('${id}', '${user}', '"${text}"');`;
const row = id => ok(`SELECT concat_ws('|', transcript->0->>'text', topics->0->>'title', summary#>>'{}') FROM video_analyses WHERE youtube_id = '${id}'`);

try {
  await ready();
  // The production table, policies and grants as they were before this migration.
  ok(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE TABLE video_analyses(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), youtube_id text UNIQUE NOT NULL, title text NOT NULL,
      author text, duration integer, thumbnail_url text, transcript jsonb NOT NULL, topics jsonb, summary jsonb,
      suggested_questions jsonb, model_used text, language text, available_languages jsonb, created_by uuid, updated_at timestamptz);
    CREATE TABLE user_videos(user_id uuid, video_id uuid REFERENCES video_analyses, accessed_at timestamptz, UNIQUE(user_id, video_id));
    ALTER TABLE video_analyses ENABLE ROW LEVEL SECURITY; ALTER TABLE user_videos ENABLE ROW LEVEL SECURITY;
    GRANT ALL ON video_analyses, user_videos TO anon, authenticated, service_role;
    CREATE POLICY "Anyone can view video analyses" ON video_analyses FOR SELECT USING (true);
    CREATE POLICY "System can insert video analyses" ON video_analyses FOR INSERT WITH CHECK (true);
    CREATE POLICY "System can update video analyses" ON video_analyses FOR UPDATE USING (true);
    CREATE POLICY "Authenticated users can create video analyses" ON video_analyses FOR INSERT TO authenticated WITH CHECK (true);
    CREATE POLICY "Authenticated users can update video analyses" ON video_analyses FOR UPDATE TO authenticated USING (true);`);
  const direct = `INSERT INTO video_analyses(youtube_id, title, transcript, topics) VALUES ('direct', 't', '[]', '[]');`;
  const deface = `UPDATE video_analyses SET summary = '"hacked"';`;
  for (const role of ['anon', 'authenticated']) ok(`BEGIN; ${direct} ${deface} ROLLBACK;`, role);

  const migration = readFileSync(new URL('../supabase/migrations/20261231120000_server_only_video_writes.sql', import.meta.url), 'utf8');
  ok(migration);
  // The earlier migrations granted the functions to client roles by name.
  ok('GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO anon, authenticated;');
  ok(migration);

  for (const role of ['anon', 'authenticated']) {
    for (const sql of [direct, deface, 'DELETE FROM video_analyses;', save('rpc', 'x', owner), update('owned', owner, 'hacked')]) denied(sql, role);
    assert.equal(ok('SELECT count(*) FROM video_analyses', role), '0');
  }

  const server = sql => ok(sql, 'service_role');
  const id = server(save('owned', 'first', owner));
  assert.equal(server(save('owned', 'fake', other)), id);
  assert.equal(server(save('owned', 'fake')), id);
  assert.equal(row('owned'), 'first|first');
  assert.equal(server(update('owned', other, 'hacked')), 'f');
  assert.equal(server(update('owned', owner, 'mine')), 't');
  server(save('owned', 'again', owner));
  assert.equal(server(update('owned', owner, 'newer')), 't');
  assert.equal(row('owned'), 'again|again|newer');
  assert.equal(ok(`SELECT count(*) FROM user_videos WHERE video_id = '${id}'`), '2');

  server(save('guest', 'first'));
  server(save('guest', 'fake'));
  server(save('guest', 'fake', other));
  assert.equal(server(update('guest', other, 'filled')), 't');
  const saved = ok("SELECT updated_at FROM video_analyses WHERE youtube_id = 'guest'");
  assert.equal(server(update('guest', owner, 'hacked')), 't');
  assert.equal(ok("SELECT updated_at FROM video_analyses WHERE youtube_id = 'guest'"), saved);
  assert.equal(row('guest'), 'first|first|filled');

  for (const [id, topics] of [['empty', "'[]'"], ['null', 'NULL']]) {
    ok(`INSERT INTO video_analyses(youtube_id, title, transcript, topics, summary, suggested_questions)
      VALUES ('${id}', 't', '[{"text":"old"}]', ${topics}, '""', '[]')`);
    server(save(id, 'repaired', other));
    assert.equal(server(update(id, other, 'filled')), 't');
    server(`SELECT update_video_analysis_secure('${id}', '${other}', null, '["Why?"]')`);
    assert.equal(row(id), 'repaired|repaired|filled');
    assert.equal(ok(`SELECT suggested_questions FROM video_analyses WHERE youtube_id = '${id}'`), '["Why?"]');
  }

  // Saved filler looks like highlights to the function, so the route clears it before saving real ones.
  const clear = title => server(`UPDATE video_analyses SET topics = '[]' WHERE youtube_id = 'filler' AND topics->0->>'title' = '${title}'`);
  ok(`INSERT INTO video_analyses(youtube_id, title, transcript, topics, created_by)
    VALUES ('filler', 't', '[{"text":"old"}]', '[{"title":"Highlights from 00:00-05:00"}]', '${owner}')`);
  server(save('filler', 'real', other));
  assert.match(row('filler'), /^old\|/);
  clear('Highlights from 00:00-05:00');
  server(save('filler', 'real', other));
  clear('Highlights from 00:00-05:00');
  server(save('filler', 'late', other));
  assert.equal(row('filler'), 'real|real');

  // The first save holds its transaction open while the second arrives.
  const first = start(`BEGIN; ${save('race', 'first', owner)} SELECT pg_sleep(2); COMMIT;`, 'service_role');
  await delay(1_000);
  const second = server(save('race', 'second', other));
  assert.ok((await first).includes(second));
  assert.equal(row('race'), 'first|first');
  assert.equal(server(update('missing', owner, 'x')), 'f');
  console.log('Video writes: public roles denied, owners replace, everyone else only fills gaps');
} finally { close(); }
