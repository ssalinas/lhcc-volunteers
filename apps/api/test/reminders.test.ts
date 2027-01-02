import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addDays } from 'date-fns';
import { clearMail, makeEvent, makeTeam, makeUser, sentMail, setAvailable, setupDb } from './helpers.js';
import { db } from '../src/db/client.js';
import { availabilityReminderCycles } from '../src/db/schema/core.schema.js';
import { updateUser } from '../src/modules/users/service.js';
import { runAvailabilityReminderCycle, sendAvailabilityRemindersNow } from '../src/jobs/sendAvailabilityReminders.js';
import { setAvailabilityRemindersAutomatic } from '../src/lib/settings.js';

const KICKOFF = new Date('2030-03-25T14:00:00Z');
type User = Awaited<ReturnType<typeof makeUser>>;
let admin: User, waiting: User, answered: User, optedOut: User, inactive: User;
let date: string;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: KICKOFF });
  await setupDb();
  [admin, waiting, answered, optedOut, inactive] = [
    await makeUser('Ada Admin', { role: 'admin' }),
    await makeUser('Wanda Waiting'),
    await makeUser('Andy Answered'),
    await makeUser('Olga Optout'),
    await makeUser('Ina Inactive', { active: false }),
  ];
  const team = await makeTeam('Greeters', [waiting, answered, optedOut, inactive]);
  date = (await makeEvent(admin.id, team.id, 12)).date;
  await setAvailable(answered.id, date);
  // "All Volunteers" isn't on this role, so only the team members above have a date to answer.
  await updateUser(optedOut.id, { receiveAvailabilityReminders: false });
});
afterAll(() => vi.useRealTimers());

beforeEach(async () => {
  vi.setSystemTime(KICKOFF);
  clearMail();
  await db.delete(availabilityReminderCycles);
});

const recipients = () => sentMail().map((m) => m.to);
const runOn = (daysAfterKickoff: number) => {
  vi.setSystemTime(addDays(KICKOFF, daysAfterKickoff));
  clearMail();
  return runAvailabilityReminderCycle();
};

describe('automatic reminders', () => {
  it('sends nothing before the 25th', async () => {
    expect(await runOn(-1)).toMatchObject({ kickoffsSent: 0 });
    expect(recipients()).toEqual([]);
  });

  it('only emails people who still owe an answer, once per day', async () => {
    await runOn(0);
    expect(recipients()).toEqual([waiting.email]);
    await runOn(0);
    expect(recipients()).toEqual([]);
  });

  it('follows up every other day and stops after four emails', async () => {
    let total = 0;
    for (let day = 0; day <= 10; day++) {
      await runOn(day);
      total += sentMail().length;
    }
    expect(total).toBe(4);
  });

  it('stops once the person answers', async () => {
    await runOn(0);
    await setAvailable(waiting.id, date);
    expect(await runOn(2)).toMatchObject({ resolved: 1, followupsSent: 0 });
    const { clearAvailabilityForDate } = await import('../src/modules/availability/service.js');
    await clearAvailabilityForDate(waiting.id, date);
  });

  it('can be switched off by an admin', async () => {
    await setAvailabilityRemindersAutomatic(false, admin.id);
    expect(await runOn(0)).toMatchObject({ skipped: true });
    expect(recipients()).toEqual([]);
    await setAvailabilityRemindersAutomatic(true, admin.id);
  });
});

it('“Send now” respects opt-out and inactive accounts', async () => {
  await sendAvailabilityRemindersNow();
  expect(recipients()).toEqual([waiting.email]);
});
