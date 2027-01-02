import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test as base, expect, type Page } from '@playwright/test';
import { BASE_URL, DATA_DIR } from './env.mjs';

/** Every test fails on a JavaScript error, a console error or a failed API call. */
export const test = base.extend<{ problems: string[] }>({
  problems: [
    async ({ page }, use) => {
      const problems: string[] = [];
      page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
      page.on('console', (m) => {
        if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) problems.push(`console: ${m.text()}`);
      });
      page.on('response', (r) => {
        if (r.url().includes('/api/') && r.status() >= 400) problems.push(`${r.status()} ${r.url()}`);
      });
      await use(problems);
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

/** Signs in with the cookies saved by global-setup.mjs, and skips the first-visit tour. */
export async function logIn(page: Page, role: 'admin' | 'volunteer') {
  await page.context().addCookies(JSON.parse(readFileSync(join(DATA_DIR, `${role}.cookies.json`), 'utf8')));
  if (role === 'volunteer') await page.request.post('/api/me/tour-seen', { headers: { origin: BASE_URL } });
}

// Already too wide for a phone when these tests were written. Remove a name once its page is fixed.
const WIDE_ON_PHONES = ['occurrence', 'users'];

/** The page has rendered, fits the screen, and a full-page picture goes in the report. */
export async function checkPage(page: Page, name: string) {
  await expect(page.getByText('Loading…')).toHaveCount(0);
  await page.waitForLoadState('networkidle');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (!(test.info().project.name === 'phone' && WIDE_ON_PHONES.includes(name))) {
    expect.soft(overflow, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
  }
  await test.info().attach(name, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
}
