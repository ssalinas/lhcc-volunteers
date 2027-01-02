import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkPage, expect, logIn, test } from './fixtures';
import { DATA_DIR, RESPOND_TOKEN, VOLUNTEER } from './env.mjs';

const ids = () => JSON.parse(readFileSync(join(DATA_DIR, 'ids.json'), 'utf8')) as { eventId: string; occurrenceId: string };

test('login page', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('button', { name: 'I have a password' })).toBeVisible();
  await checkPage(page, 'login');

  await page.getByRole('button', { name: 'I have a password' }).click();
  await page.getByLabel('Your email address').fill(VOLUNTEER.email);
  await page.getByLabel('Password').fill(VOLUNTEER.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('button', { name: /Sign out|Open menu/ }).first()).toBeVisible();
});

test('volunteer pages', async ({ page }) => {
  await logIn(page, 'volunteer');
  for (const [path, heading] of [
    ['/', /\d{4}$/],
    ['/availability', 'My Availability'],
    ['/teams', 'Teams'],
    [`/occurrences/${ids().occurrenceId}`, 'Sunday Worship'],
  ] as const) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    await checkPage(page, path.split('/')[1] || 'calendar');
  }
});

test('admin pages', async ({ page }) => {
  const { eventId, occurrenceId } = ids();
  await logIn(page, 'admin');
  for (const [name, path, heading] of [
    ['events', '/admin/events', 'Events'],
    ['new-event', '/admin/events/new', 'New Event'],
    ['edit-event', `/admin/events/${eventId}`, 'Edit Event'],
    ['batch-schedule', '/admin/schedule', 'Batch Scheduling'],
    ['occurrence', `/admin/occurrences/${occurrenceId}`, 'Sunday Worship'],
    ['availability-grid', '/admin/availability', "Who's Answered?"],
    ['reminders', '/admin/reminders', 'Reminders'],
    ['manage-teams', '/admin/teams', 'Manage Teams'],
    ['users', '/admin/users', 'Users'],
    ['reports', '/admin/reports', 'Reports'],
  ]) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1, name: heading, exact: true })).toBeVisible();
    await checkPage(page, name);
  }
});

// An email scanner opens every link, so opening one must not record an answer by itself.
test('email answer link saves only after a tap', async ({ page }) => {
  await page.goto(`/respond?t=${RESPOND_TOKEN}`);
  await expect(page.getByRole('heading', { name: 'When will you be in church?' })).toBeVisible();
  const before = await (await page.request.get(`/api/respond/${RESPOND_TOKEN}`)).json();
  // Each screen size uses its own date, because both run against the same server.
  const open = before.dates.filter((d: { status: string | null }) => d.status === null);
  const { date } = open[test.info().project.name === 'phone' ? 1 : 0];

  await page.goto(`/respond?t=${RESPOND_TOKEN}&d=${date}&s=unavailable`);
  await expect(page.getByRole('button', { name: 'Yes, save my answer' })).toBeVisible();
  await checkPage(page, 'respond-confirm');
  const statusOf = async () =>
    (await (await page.request.get(`/api/respond/${RESPOND_TOKEN}`)).json()).dates.find((d: { date: string }) => d.date === date).status;
  expect(await statusOf()).toBeNull();

  await page.getByRole('button', { name: 'Yes, save my answer' }).click();
  await expect(page.getByRole('heading', { name: 'Thank you, Vera!' })).toBeVisible();
  expect(await statusOf()).toBe('unavailable');
});

test('a volunteer’s availability answer is still there after a reload', async ({ page }) => {
  await logIn(page, 'volunteer');
  await page.goto('/availability');
  const buttons = page.getByRole('button', { name: 'Available', exact: true });
  await expect(buttons.first()).toBeVisible();
  // Dates at the far end, which no other test answers; one per screen size.
  const index = (await buttons.count()) - (test.info().project.name === 'phone' ? 2 : 1);
  await expect(buttons.nth(index)).toHaveAttribute('aria-pressed', 'false');
  await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'PUT' && r.ok()),
    buttons.nth(index).click(),
  ]);
  await page.reload();
  await expect(buttons.nth(index)).toHaveAttribute('aria-pressed', 'true');
});
