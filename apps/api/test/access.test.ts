import { beforeAll, describe, expect, it } from 'vitest';
import { as, makeUser, setupApp, signIn, PASSWORD, type App } from './helpers.js';
import { db } from '../src/db/client.js';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const ISO = '2030-01-01T00:00:00.000Z';
const range = `from=${ISO}&to=${ISO}`;
const roleBody = { teamId: 'x', name: 'x' };

// Every route must be listed in exactly one of these three tables. A request here has to be
// valid enough to pass schema validation, so that it reaches the access check.
const ADMIN: [Method, string, string?, object?][] = [
  ['GET', '/api/admin/users'],
  ['POST', '/api/admin/users', undefined, { name: 'x', email: 'x@example.com' }],
  ['PATCH', '/api/admin/users/:id', undefined, {}],
  ['DELETE', '/api/admin/users/:id'],
  ['POST', '/api/admin/users/:id/send-welcome'],
  ['GET', '/api/admin/availability-grid', `/api/admin/availability-grid?${range}`],
  ['GET', '/api/availability/:userId'],
  ['PUT', '/api/availability/:userId/dates/:date', undefined, { status: 'available' }],
  ['PUT', '/api/availability/:userId/dates/:date/comment', undefined, { comment: 'x' }],
  ['DELETE', '/api/availability/:userId/dates/:date'],
  ['GET', '/api/events'],
  ['GET', '/api/admin/tags'],
  ['GET', '/api/events/:id'],
  ['POST', '/api/events', undefined, { name: 'x', isRecurring: false, occurrenceDate: '2030-01-01', defaultStartTime: '10:00' }],
  ['PATCH', '/api/events/:id', undefined, {}],
  ['DELETE', '/api/events/:id'],
  ['POST', '/api/events/:id/role-templates', undefined, roleBody],
  ['DELETE', '/api/events/:id/role-templates/:templateId'],
  ['POST', '/api/events/:id/regenerate-occurrences'],
  ['PATCH', '/api/occurrences/:id', undefined, {}],
  ['POST', '/api/occurrences/:id/roles', undefined, roleBody],
  ['DELETE', '/api/occurrences/:id/roles/:roleId'],
  ['GET', '/api/occurrences/:id/eligible-candidates', '/api/occurrences/x/eligible-candidates?roleId=x'],
  ['GET', '/api/admin/schedule-grid', `/api/admin/schedule-grid?eventId=x&${range}`],
  ['POST', '/api/occurrences/:id/auto-schedule', undefined, {}],
  ['POST', '/api/assignments', undefined, { volunteerRoleId: 'x', userId: 'x' }],
  ['PATCH', '/api/assignments/:id', undefined, {}],
  ['DELETE', '/api/assignments/:id'],
  ['POST', '/api/teams', undefined, { name: 'x' }],
  ['PATCH', '/api/teams/:id', undefined, {}],
  ['DELETE', '/api/teams/:id'],
  ['GET', '/api/reports/volunteer-history'],
  ['GET', '/api/reports/team-summary'],
  ['GET', '/api/reports/coverage', `/api/reports/coverage?${range}`],
  ['GET', '/api/admin/backups'],
  ['POST', '/api/admin/backups/run'],
  ['POST', '/api/schedule/notify', undefined, { occurrenceIds: ['x'] }],
  ['GET', '/api/admin/schedule-notifications/last-sent'],
  ['POST', '/api/admin/availability-reminders/send-now'],
  ['GET', '/api/admin/availability-reminders/status'],
  ['PUT', '/api/admin/availability-reminders/automatic', undefined, { enabled: false }],
];

const SIGNED_IN: [Method, string, string?, object?][] = [
  ['GET', '/api/me'],
  ['PATCH', '/api/me/preferences', undefined, { receiveAvailabilityReminders: true }],
  ['POST', '/api/me/tour-seen'],
  ['GET', '/api/availability/me'],
  ['PUT', '/api/availability/me/dates/:date', undefined, { status: 'available' }],
  ['PUT', '/api/availability/me/dates/:date/comment', undefined, { comment: 'x' }],
  ['DELETE', '/api/availability/me/dates/:date'],
  ['GET', '/api/occurrences', `/api/occurrences?${range}`],
  ['GET', '/api/occurrences/:id'],
  ['GET', '/api/assignments/mine'],
  ['GET', '/api/teams'],
  ['GET', '/api/teams/:id/members'],
  ['POST', '/api/teams/:id/members', undefined, {}],
  ['DELETE', '/api/teams/:id/members/:userId'],
];

const PUBLIC = [
  'GET /api/health',
  'GET /api/login-options',
  'GET /api/auth/*',
  'POST /api/auth/*',
  'GET /api/respond/:token',
  'PUT /api/respond/:token/dates/:date',
  'PUT /api/respond/:token/dates/:date/comment',
  'DELETE /api/respond/:token/dates/:date',
];

const concrete = (path: string) => path.replace(':date', '2030-01-01').replace(/:\w+/g, 'x');

let app: App;
const registered: string[] = [];
let volunteer: ReturnType<typeof as>;
let pending: ReturnType<typeof as>;

beforeAll(async () => {
  app = await setupApp((route) => {
    for (const method of [route.method].flat()) {
      if (method !== 'HEAD' && method !== 'OPTIONS') registered.push(`${method} ${route.url}`);
    }
  });
  const v = await makeUser('Vera Volunteer');
  volunteer = as(app, await signIn(app, v.email));
  // Signed in first, then deactivated: the existing session must stop working too.
  const p = await makeUser('Pat Pending');
  pending = as(app, await signIn(app, p.email));
  const { user } = await import('../src/db/schema/auth.schema.js');
  const { eq } = await import('drizzle-orm');
  await db.update(user).set({ active: false }).where(eq(user.id, p.id));
});

it('lists every route as admin, signed-in or public', () => {
  const listed = [...ADMIN, ...SIGNED_IN].map(([m, p]) => `${m} ${p}`).concat(PUBLIC);
  expect(registered.filter((r) => !listed.includes(r))).toEqual([]);
  expect(listed.filter((r) => !registered.includes(r))).toEqual([]);
});

describe.each(ADMIN)('admin only: %s %s', (method, path, url, payload) => {
  it('rejects visitors and volunteers', async () => {
    const request = { method, url: url ?? concrete(path), payload };
    expect((await app.inject(request)).statusCode).toBe(401);
    expect((await volunteer(request)).statusCode).toBe(403);
  });
});

describe.each(SIGNED_IN)('sign-in required: %s %s', (method, path, url, payload) => {
  it('rejects visitors and unapproved accounts', async () => {
    const request = { method, url: url ?? concrete(path), payload };
    expect((await app.inject(request)).statusCode).toBe(401);
    expect((await pending(request)).statusCode).toBe(403);
  });
});

it('does not let the public create an account', async () => {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/sign-up/email',
    headers: { origin: 'http://localhost:3000' },
    payload: { email: 'stranger@example.com', password: PASSWORD, name: 'Stranger' },
  });
  expect(res.statusCode).toBe(403);
  expect(await db.query.user.findFirst({ where: (u, { eq }) => eq(u.email, 'stranger@example.com') })).toBeUndefined();
});

it('does not let a volunteer edit another volunteer’s team membership', async () => {
  const other = await makeUser('Olive Other');
  const res = await volunteer({ method: 'POST', url: '/api/teams/x/members', payload: { userId: other.id } });
  expect(res.statusCode).toBe(403);
});
