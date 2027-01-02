import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { formatInTimeZone } from 'date-fns-tz';
import { assign, makeEvent, makeTeam, makeUser, setupDb } from './helpers.js';
import { db } from '../src/db/client.js';
import * as eventsService from '../src/modules/events/service.js';
import * as teamsService from '../src/modules/teams/service.js';
import { generateAllOccurrences } from '../src/jobs/generateOccurrences.js';

let admin: Awaited<ReturnType<typeof makeUser>>;

beforeAll(async () => {
  // A fixed "today" just before US daylight saving ends, so the dates below cross the change.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2030-10-20T12:00:00Z') });
  await setupDb();
  admin = await makeUser('Ada Admin', { role: 'admin' });
});
afterAll(() => vi.useRealTimers());

const datesFor = (eventId: string) =>
  db.query.eventOccurrences.findMany({
    where: (o, { eq }) => eq(o.eventId, eventId),
    orderBy: (o, { asc }) => [asc(o.startAt)],
    with: { roles: { with: { assignments: true } } },
  });

async function weeklySundays(teamId: string) {
  return eventsService.createEvent(
    {
      name: 'Sunday service',
      isRecurring: true,
      rrule: 'FREQ=WEEKLY;BYDAY=SU',
      dtstart: '2030-10-20T00:00:00.000Z',
      defaultStartTime: '10:00',
      defaultDurationMinutes: 60,
      timezone: 'America/New_York',
      tags: [],
      roleTemplates: [{ teamId, name: 'Greeter', slotsCount: 2, stackable: false, sortOrder: 0 }],
    },
    admin.id,
  );
}

describe('recurring events', () => {
  it('stays at 10am church time across daylight saving, without duplicates', async () => {
    const event = await weeklySundays((await makeTeam('Greeters')).id);
    const dates = await datesFor(event.id);
    expect(dates.length).toBeGreaterThanOrEqual(6);
    for (const o of dates) expect(formatInTimeZone(o.startAt, 'America/New_York', 'EEEE HH:mm')).toBe('Sunday 10:00');
    expect(new Set(dates.map((o) => o.startAt.getUTCHours()))).toEqual(new Set([14, 15]));

    await generateAllOccurrences();
    expect(await datesFor(event.id)).toHaveLength(dates.length);
  });

  it('keeps assigned volunteers when a role is removed and re-added', async () => {
    const a = await makeUser('Keeper');
    const team = await makeTeam('Keepers', [a]);
    const event = await weeklySundays(team.id);
    const [first] = await datesFor(event.id);
    await assign(first.roles[0].id, a.id, admin.id);

    await eventsService.deleteRoleTemplate(event.id, event.roleTemplates[0].id);
    let dates = await datesFor(event.id);
    expect(dates[0].roles[0].assignments).toHaveLength(1);
    expect(dates.slice(1).flatMap((o) => o.roles)).toEqual([]);

    await eventsService.addRoleTemplate(event.id, { teamId: team.id, name: ' greeter ', slotsCount: 2, stackable: false, sortOrder: 0 });
    dates = await datesFor(event.id);
    for (const o of dates) expect(o.roles).toHaveLength(1);
    expect(dates[0].roles[0].assignments.map((x) => x.userId)).toEqual([a.id]);
  });
});

describe('removing a team', () => {
  it('is refused while upcoming dates use it', async () => {
    const team = await makeTeam('Busy');
    await makeEvent(admin.id, team.id, 5);
    await expect(teamsService.removeTeam(team.id)).rejects.toMatchObject({ statusCode: 409 });
  });

  it('deletes an unused team', async () => {
    const team = await makeTeam('Unused');
    await expect(teamsService.removeTeam(team.id)).resolves.toEqual({ archived: false });
  });
});
