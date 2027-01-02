import { fileURLToPath } from 'node:url';
import type { InjectOptions, RouteOptions } from 'fastify';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { addDays } from 'date-fns';
import { eq } from 'drizzle-orm';
import { vi } from 'vitest';
import { toAppDateKey } from '@lhcc/shared';
import { buildApp } from '../src/app.js';
import { db } from '../src/db/client.js';
import { user } from '../src/db/schema/auth.schema.js';
import { ensureSystemTeams } from '../src/jobs/ensureSystemTeams.js';
import { sendMail, type MailMessage } from '../src/lib/mailer.js';
import * as assignmentsService from '../src/modules/assignments/service.js';
import * as availabilityService from '../src/modules/availability/service.js';
import * as eventsService from '../src/modules/events/service.js';
import * as teamsService from '../src/modules/teams/service.js';
import * as usersService from '../src/modules/users/service.js';

export const PASSWORD = 'test-password-123';
const migrationsFolder = fileURLToPath(new URL('../src/db/migrations', import.meta.url));

export async function setupDb() {
  migrate(db, { migrationsFolder });
  await ensureSystemTeams();
}

export async function setupApp(onRoute?: (route: RouteOptions) => void) {
  await setupDb();
  const app = await buildApp({ onRoute });
  await app.ready();
  return app;
}

export type App = Awaited<ReturnType<typeof setupApp>>;

export function sentMail(): MailMessage[] {
  return vi.mocked(sendMail).mock.calls.map(([message]) => message);
}

export function clearMail() {
  vi.mocked(sendMail).mockClear();
}

let counter = 0;

export async function makeUser(name: string, overrides: { role?: 'admin' | 'volunteer'; active?: boolean } = {}) {
  const email = `${name.toLowerCase().match(/[a-z]+/g)!.join('.')}.${++counter}@example.com`;
  const created = await usersService.createUser({ name, email, role: overrides.role ?? 'volunteer', password: PASSWORD });
  if (overrides.active === false) {
    await db.update(user).set({ active: false }).where(eq(user.id, created.id));
  }
  return created;
}

/** Signs in over HTTP and returns the Cookie header to send with later requests. */
export async function signIn(app: App, email: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/sign-in/email',
    headers: { origin: 'http://localhost:3000' },
    payload: { email, password: PASSWORD },
  });
  if (res.statusCode !== 200) throw new Error(`sign-in failed: ${res.statusCode} ${res.body}`);
  return res.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
}

export function as(app: App, cookie: string) {
  return (options: InjectOptions) => app.inject({ ...options, headers: { cookie, ...options.headers } });
}

export async function makeTeam(name: string, members: { id: string }[] = []) {
  const team = await teamsService.createTeam({ name: `${name} ${++counter}` });
  for (const member of members) await teamsService.addMember(team.id, member.id);
  return team;
}

export const daysFromNow = (days: number) => addDays(new Date(), days);
export const dateKey = (days: number) => toAppDateKey(daysFromNow(days));

/** A one-off event `inDays` from now with a single role, returning its occurrence and role ids. */
export async function makeEvent(
  createdBy: string,
  teamId: string,
  inDays: number,
  role: { name?: string; slotsCount?: number; stackable?: boolean } = {},
) {
  const event = await eventsService.createEvent(
    {
      name: `Event ${++counter}`,
      isRecurring: false,
      occurrenceDate: dateKey(inDays),
      defaultStartTime: '10:00',
      defaultDurationMinutes: 60,
      timezone: 'America/New_York',
      tags: [],
      roleTemplates: [
        { teamId, name: role.name ?? 'Greeter', slotsCount: role.slotsCount ?? 1, stackable: role.stackable ?? false, sortOrder: 0 },
      ],
    },
    createdBy,
  );
  const occurrence = await db.query.eventOccurrences.findFirst({
    where: (o, { eq }) => eq(o.eventId, event.id),
    with: { roles: true },
  });
  return { eventId: event.id, occurrenceId: occurrence!.id, roleId: occurrence!.roles[0].id, date: dateKey(inDays) };
}

export const setAvailable = (userId: string, date: string, status: 'available' | 'unavailable' = 'available') =>
  availabilityService.setAvailabilityForDate(userId, date, status);

export const assign = (volunteerRoleId: string, userId: string, adminId: string) =>
  assignmentsService.createAssignment({ volunteerRoleId, userId, force: false }, adminId);
