import { execFileSync, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// Every suite gets a disposable cluster with no published ports or external credentials.
export function localPostgres(suite) {
  const container = `longcut-${suite}-test-${process.pid}-${Date.now()}`;
  execFileSync('docker', ['run', '--rm', '-d', '--network', 'none', '--name', container, '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', 'postgres:17']);
  return {
    container,
    async ready() {
      // The image starts a temporary socket-only server during initdb, then
      // shuts it down. Only the final server accepts TCP on container localhost.
      const probe = ['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'];
      for (let i = 0; i < 60; i++) {
        const result = spawnSync('docker', probe, { timeout: 5_000 });
        if (result.error) throw result.error;
        if (result.status === 0) return;
        await delay(500);
      }
      throw new Error('Disposable PostgreSQL did not become ready');
    },
    close() {
      const result = spawnSync('docker', ['rm', '-f', container], { timeout: 10_000, encoding: 'utf8' });
      if (result.status !== 0) {
        console.error('Could not remove test container', container, result.error ?? result.stderr);
        process.exitCode = 1;
      }
    },
  };
}
