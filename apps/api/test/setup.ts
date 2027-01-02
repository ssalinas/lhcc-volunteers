import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, vi } from 'vitest';

// Runs before each test file imports the app. Every file gets its own throwaway database, and
// these values are forced, so tests can never touch a real database or send real email.
const dir = mkdtempSync(join(tmpdir(), 'lhcc-test-'));
Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_PATH: join(dir, 'test.sqlite'),
  BETTER_AUTH_SECRET: 'test-secret-that-is-long-enough',
  BETTER_AUTH_URL: 'http://localhost:3000',
  TRUSTED_ORIGINS: 'http://localhost:5173',
});
for (const key of ['SMTP_USER', 'SMTP_APP_PASSWORD', 'APP_URL', 'GOOGLE_CLIENT_ID', 'R2_ACCOUNT_ID']) {
  delete process.env[key];
}

vi.mock('../src/lib/mailer.js', () => ({
  isMailerConfigured: () => true,
  sendMail: vi.fn(async () => {}),
}));

afterAll(() => rmSync(dir, { recursive: true, force: true }));
