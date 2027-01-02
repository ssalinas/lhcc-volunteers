import { beforeAll, describe, expect, it } from 'vitest';
import { assign, makeEvent, makeTeam, makeUser, setAvailable, setupDb } from './helpers.js';
import { autoScheduleOccurrence } from '../src/modules/scheduling/autoSchedule.js';
import { getFairnessRankedCandidates } from '../src/modules/scheduling/fairness.js';
import { getOccurrence } from '../src/modules/occurrences/service.js';
import * as assignmentsService from '../src/modules/assignments/service.js';
import * as occurrencesService from '../src/modules/occurrences/service.js';

let admin: Awaited<ReturnType<typeof makeUser>>;

beforeAll(async () => {
  await setupDb();
  admin = await makeUser('Ada Admin', { role: 'admin' });
});

async function assignedUserIds(occurrenceId: string) {
  const occurrence = await getOccurrence(occurrenceId);
  return occurrence.roles.flatMap((r) => r.assignments.filter((a) => a.status !== 'declined').map((a) => a.userId));
}

describe('auto-schedule', () => {
  it('only picks active members who said they are available', async () => {
    const [yes, no, silent, inactive] = await Promise.all([
      makeUser('Yes'),
      makeUser('No'),
      makeUser('Silent'),
      makeUser('Inactive', { active: false }),
    ]);
    const team = await makeTeam('Greeters', [yes, no, silent, inactive]);
    const e = await makeEvent(admin.id, team.id, 7, { slotsCount: 4 });
    await setAvailable(yes.id, e.date);
    await setAvailable(no.id, e.date, 'unavailable');
    await setAvailable(inactive.id, e.date);

    const result = await autoScheduleOccurrence(e.occurrenceId, admin.id);

    expect(await assignedUserIds(e.occurrenceId)).toEqual([yes.id]);
    expect(result.gaps).toMatchObject([{ slotsNeeded: 4, slotsFilled: 1, reason: 'all_candidates_exhausted' }]);
  });

  it('is safe to run twice', async () => {
    const a = await makeUser('Twice');
    const team = await makeTeam('Twice', [a]);
    const e = await makeEvent(admin.id, team.id, 8);
    await setAvailable(a.id, e.date);
    await autoScheduleOccurrence(e.occurrenceId, admin.id);
    const again = await autoScheduleOccurrence(e.occurrenceId, admin.id);
    expect(again.createdAssignments).toEqual([]);
    expect(await assignedUserIds(e.occurrenceId)).toEqual([a.id]);
  });

  it('gives the slot to whoever has served less recently', async () => {
    const [busy, rested] = [await makeUser('Busy'), await makeUser('Rested')];
    const team = await makeTeam('Fair', [busy, rested]);
    const past = await makeEvent(admin.id, team.id, -7);
    await assign(past.roleId, busy.id, admin.id);
    const e = await makeEvent(admin.id, team.id, 9);
    await setAvailable(busy.id, e.date);
    await setAvailable(rested.id, e.date);

    await autoScheduleOccurrence(e.occurrenceId, admin.id);

    expect(await assignedUserIds(e.occurrenceId)).toEqual([rested.id]);
    const ranked = await getFairnessRankedCandidates(team.id, e.occurrenceId, (await getOccurrence(e.occurrenceId)).startAt, e.eventId);
    expect(ranked.map((c) => c.userId)).toEqual([rested.id, busy.id]);
  });

  it('only fills the roles named in the filter', async () => {
    const a = await makeUser('Filtered');
    const team = await makeTeam('Filter', [a]);
    const e = await makeEvent(admin.id, team.id, 10, { name: 'Singers' });
    await setAvailable(a.id, e.date);
    await autoScheduleOccurrence(e.occurrenceId, admin.id, ['Greeter']);
    expect(await assignedUserIds(e.occurrenceId)).toEqual([]);
    await autoScheduleOccurrence(e.occurrenceId, admin.id, ['Singers']);
    expect(await assignedUserIds(e.occurrenceId)).toEqual([a.id]);
  });
});

describe('one role per date', () => {
  it('refuses a second role unless it is stackable or forced', async () => {
    const a = await makeUser('Double');
    const team = await makeTeam('Double', [a]);
    const e = await makeEvent(admin.id, team.id, 11);
    const second = await occurrencesService.addAdHocRole(e.occurrenceId, { teamId: team.id, name: 'Usher', slotsCount: 1, stackable: false });
    const stackable = await occurrencesService.addAdHocRole(e.occurrenceId, { teamId: team.id, name: 'Coffee', slotsCount: 1, stackable: true });
    await assign(e.roleId, a.id, admin.id);

    await expect(assign(second.id, a.id, admin.id)).rejects.toMatchObject({ statusCode: 409 });
    await expect(assign(e.roleId, a.id, admin.id)).rejects.toMatchObject({ statusCode: 409 });
    await expect(assign(stackable.id, a.id, admin.id)).resolves.toBeDefined();
    await expect(
      assignmentsService.createAssignment({ volunteerRoleId: second.id, userId: a.id, force: true }, admin.id),
    ).resolves.toBeDefined();
  });

  it('lets a declined volunteer be assigned again', async () => {
    const a = await makeUser('Declined');
    const team = await makeTeam('Declined', [a]);
    const e = await makeEvent(admin.id, team.id, 12);
    const first = await assign(e.roleId, a.id, admin.id);
    await assignmentsService.updateAssignment(first.id, { status: 'declined' });
    await expect(assign(e.roleId, a.id, admin.id)).resolves.toMatchObject({ id: first.id, status: 'scheduled' });
  });
});
