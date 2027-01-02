// What a deploy does to the live database: a database created and filled by the code on main is
// migrated by this branch, and nothing may be lost.
//
//   node e2e/upgrade-check.mjs <path to a built checkout of main>
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { ADMIN, BASE_URL, DATA_DIR, ROOT } from './env.mjs';
import { startServer, stopServer } from './server.mjs';
import { seedDemoData, signInCookies } from './demo-data.mjs';

const baseDir = resolve(process.argv[2] ?? assert.fail('usage: upgrade-check.mjs <built checkout of main>'));
const databasePath = join(DATA_DIR, 'upgrade.sqlite');
const journal = (root) =>
  JSON.parse(readFileSync(join(root, 'apps/api/src/db/migrations/meta/_journal.json'), 'utf8')).entries;

// Migrations already on main have run on the live database, so they must stay exactly as they are,
// and anything new must be dated after them or Drizzle skips it.
const [before, after] = [journal(baseDir), journal(ROOT)];
assert.deepEqual(after.slice(0, before.length), before, 'a migration that is already on main was changed or removed');
for (const entry of after.slice(before.length)) {
  assert.ok(entry.when > before.at(-1).when, `${entry.tag} is dated before main's last migration and would be skipped`);
}
for (const { tag } of before) {
  const sql = (root) => readFileSync(join(root, `apps/api/src/db/migrations/${tag}.sql`), 'utf8');
  assert.equal(sql(ROOT), sql(baseDir), `${tag}.sql was edited after reaching main`);
}

function rowCounts() {
  const db = new Database(databasePath, { readonly: true });
  const tables = db.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '\\_\\_%' escape '\\'").all();
  const counts = Object.fromEntries(tables.map((t) => [t.name, db.prepare(`select count(*) as n from "${t.name}"`).get().n]));
  assert.deepEqual(db.pragma('foreign_key_check'), [], 'broken references in the database');
  db.close();
  return counts;
}

for (const suffix of ['', '-wal', '-shm']) rmSync(databasePath + suffix, { force: true });

let server = await startServer({ root: baseDir, databasePath });
await seedDemoData();
await stopServer(server);
const old = rowCounts();

server = await startServer({ databasePath }); // migrates with this branch's migrations
try {
  const upgraded = rowCounts();
  for (const [table, count] of Object.entries(old)) {
    // Sign-ins and one-time links are disposable.
    if (['session', 'verification'].includes(table)) continue;
    assert.ok(upgraded[table] >= count, `${table} had ${count} rows before the upgrade and ${upgraded[table] ?? 'no table'} after`);
  }
  const cookie = (await signInCookies(ADMIN)).map((c) => `${c.name}=${c.value}`).join('; ');
  for (const path of ['/api/me', '/api/events', '/api/teams', '/api/admin/users']) {
    const res = await fetch(BASE_URL + path, { headers: { cookie } });
    assert.equal(res.status, 200, `${path} after the upgrade`);
  }
  console.log('Upgrade check passed.');
} finally {
  await stopServer(server);
}
