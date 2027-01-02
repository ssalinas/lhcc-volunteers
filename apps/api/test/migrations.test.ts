import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import * as authSchema from '../src/db/schema/auth.schema.js';
import * as coreSchema from '../src/db/schema/core.schema.js';

// drizzle-kit's programmatic API only loads through require.
const { generateSQLiteDrizzleJson, generateSQLiteMigration } = createRequire(import.meta.url)('drizzle-kit/api');

const dir = new URL('../src/db/migrations/', import.meta.url);
const read = (path: string) => JSON.parse(readFileSync(new URL(path, dir), 'utf8'));
const journal: { idx: number; when: number; tag: string }[] = read('meta/_journal.json').entries;
const number = (tag: string) => tag.slice(0, 4);
const snapshot = (tag: string) => read(`meta/${number(tag)}_snapshot.json`);

describe('database migrations', () => {
  it('are numbered in order, with no two sharing a number', () => {
    expect(journal.map((e) => e.idx)).toEqual(journal.map((_, i) => i));
    expect(journal.map((e) => number(e.tag))).toEqual(journal.map((_, i) => String(i).padStart(4, '0')));
  });

  // Drizzle skips a migration whose timestamp is older than the last one applied, so an
  // out-of-order entry would silently never reach the live database.
  it('have strictly increasing timestamps', () => {
    for (let i = 1; i < journal.length; i++) {
      expect(journal[i].when, journal[i].tag).toBeGreaterThan(journal[i - 1].when);
    }
  });

  it('match the SQL files one to one', () => {
    const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    expect(files).toEqual(journal.map((e) => `${e.tag}.sql`));
  });

  it('have snapshots that form one chain', () => {
    for (let i = 1; i < journal.length; i++) {
      expect(snapshot(journal[i].tag).prevId, journal[i].tag).toBe(snapshot(journal[i - 1].tag).id);
    }
  });

  it('cover every schema change (run `npm run db:generate` if this fails)', async () => {
    const last = snapshot(journal.at(-1)!.tag);
    const current = await generateSQLiteDrizzleJson({ ...authSchema, ...coreSchema }, last.id);
    expect(await generateSQLiteMigration(last, current)).toEqual([]);
  });
});
