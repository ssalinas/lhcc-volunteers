import { createHash, randomUUID } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { ADMIN, DATA_DIR, RESPOND_TOKEN, VOLUNTEER } from './env.mjs';
import { startServer, stopServer } from './server.mjs';
import { seedDemoData, signInCookies } from './demo-data.mjs';

export default async function globalSetup() {
  rmSync(DATA_DIR, { recursive: true, force: true });
  const server = await startServer();
  const ids = await seedDemoData();
  // Sign each person in once and reuse the cookies: the server limits how often one address can try.
  for (const [role, who] of [['admin', ADMIN], ['volunteer', VOLUNTEER]]) {
    writeFileSync(join(DATA_DIR, `${role}.cookies.json`), JSON.stringify(await signInCookies(who)));
  }

  // Email links can't be read from a production server, so plant a known one for the volunteer.
  const db = new Database(join(DATA_DIR, 'lhcc.sqlite'));
  const { id: userId } = db.prepare('select id from user where email = ?').get(VOLUNTEER.email);
  db.prepare(
    'insert into availability_response_tokens (id, user_id, token_hash, expires_at, created_at) values (?, ?, ?, ?, ?)',
  ).run(
    randomUUID(),
    userId,
    createHash('sha256').update(RESPOND_TOKEN).digest('hex'),
    Math.floor(Date.now() / 1000) + 86_400,
    Math.floor(Date.now() / 1000),
  );
  db.close();
  writeFileSync(join(DATA_DIR, 'ids.json'), JSON.stringify(ids));

  return () => stopServer(server);
}
