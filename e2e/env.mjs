// The throwaway server the browser tests and the upgrade check run against. Nothing here points
// at real data or sends real email.
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const PORT = 3111;
export const BASE_URL = `http://localhost:${PORT}`;
export const DATA_DIR = join(ROOT, 'e2e/.data');
export const ADMIN = { email: 'admin@example.com', password: 'test-password-123', name: 'Ada Admin' };
export const VOLUNTEER = { email: 'vera@example.com', password: 'test-password-123', name: 'Vera Volunteer' };
export const RESPOND_TOKEN = 'e2e-respond-token-that-is-long-enough';

export function serverEnv(databasePath = join(DATA_DIR, 'lhcc.sqlite')) {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    NODE_ENV: 'production',
    PORT: String(PORT),
    DATABASE_PATH: databasePath,
    BETTER_AUTH_SECRET: 'e2e-only-secret-0123456789-abcdefghij',
    BETTER_AUTH_URL: BASE_URL,
    TRUSTED_ORIGINS: BASE_URL,
    // Makes the login page offer email links, as on the real server. The host leads nowhere.
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: '9',
    SMTP_USER: 'nobody@example.com',
    SMTP_APP_PASSWORD: 'unused',
    SEED_ADMIN_EMAIL: ADMIN.email,
    SEED_ADMIN_PASSWORD: ADMIN.password,
    SEED_ADMIN_NAME: ADMIN.name,
  };
}
