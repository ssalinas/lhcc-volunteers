// Starts the built app from `root` (default: this checkout) on a migrated, seeded database.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DATA_DIR, BASE_URL, ROOT, serverEnv } from './env.mjs';

export async function startServer({ root = ROOT, databasePath } = {}) {
  mkdirSync(DATA_DIR, { recursive: true });
  const env = serverEnv(databasePath);
  const api = join(resolve(root), 'apps/api');
  execFileSync('node', ['--import', 'tsx', 'src/db/migrate.ts'], { cwd: api, env, stdio: 'inherit' });
  execFileSync('node', ['--import', 'tsx', 'src/db/seed.ts'], { cwd: api, env, stdio: 'inherit' });

  // cwd is the data directory so that no .env file from the checkout gets loaded.
  const child = spawn('node', [join(api, 'dist/server.js')], { cwd: DATA_DIR, env, stdio: ['ignore', 'ignore', 'inherit'] });
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error(`server exited with code ${child.exitCode}`);
    if (await fetch(`${BASE_URL}/api/health`).then((r) => r.ok, () => false)) return child;
    await new Promise((r) => setTimeout(r, 200));
  }
  child.kill();
  throw new Error('server did not start');
}

export async function stopServer(child) {
  if (child.exitCode !== null) return;
  const exited = new Promise((r) => child.once('exit', r));
  child.kill();
  await exited;
}
