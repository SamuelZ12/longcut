import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';

// Every suite named test-*-db.mjs runs, so a new one cannot be forgotten. Each starts its own PostgreSQL in Docker.
const suites = readdirSync(import.meta.dirname).filter(name => /^test-.*-db\.mjs$/.test(name));
if (!suites.length) throw new Error('No test-*-db.mjs suites found in scripts/');
const failed = suites.filter(name => {
  console.log(`\n=== ${name}`);
  return spawnSync(process.execPath, [`scripts/${name}`], { stdio: 'inherit' }).status !== 0;
});
console.log(failed.length ? `\nFailed: ${failed.join(', ')}` : `\nAll ${suites.length} database suites passed.`);
process.exitCode = failed.length ? 1 : 0;
