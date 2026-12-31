import { eq, and, gte, lte } from 'drizzle-orm';
import { mergeTags } from '@lhcc/shared';
import type { CreateVolunteerRoleInput, UpdateOccurrenceInput } from '@lhcc/shared';
import { db } from '../../db/client.js';
import { eventOccurrences, volunteerRoles } from '../../db/schema/core.schema.js';
import { newId } from '../../lib/ids.js';
import { NotFoundError } from '../../lib/http-errors.js';

async function loadOccurrencesWithRoles(from: Date, to: Date) {
  return db.query.eventOccurrences.findMany({
    where: and(gte(eventOccurrences.startAt, from), lte(eventOccurrences.startAt, to)),
    orderBy: (o, { asc }) => [asc(o.startAt)],
    with: {
      event: true,
      roles: { with: { assignments: true, team: true } },
    },
  });
}

export async function listOccurrences(from: Date, to: Date, currentUserId?: string) {
  const rows = await loadOccurrencesWithRoles(from, to);
  return rows.map((o) => {
    const totalSlots = o.roles.reduce((sum, r) => sum + r.slotsCount, 0);
    const filledSlots = o.roles.reduce(
      (sum, r) => sum + r.assignments.filter((a) => a.status !== 'declined').length,
      0,
    );
    const isMineAssigned = currentUserId
      ? o.roles.some((r) => r.assignments.some((a) => a.userId === currentUserId && a.status !== 'declined'))
      : false;
    const teamNames = [...new Set(o.roles.map((r) => r.team.name))];
    const roleNames = [...new Set(o.roles.map((r) => r.name))];
    return {
      id: o.id,
      eventId: o.eventId,
      eventName: o.event.name,
      startAt: o.startAt.toISOString(),
      endAt: o.endAt.toISOString(),
      status: o.status,
      location: o.locationOverride ?? o.event.location,
      isMineAssigned,
      totalSlots,
      filledSlots,
      teamNames,
      roleNames,
      tags: mergeTags(o.event.tags, o.tags),
    };
  });
}

export async function getOccurrence(id: string) {
  const occurrence = await db.query.eventOccurrences.findFirst({
    where: eq(eventOccurrences.id, id),
    with: {
      event: true,
      roles: { with: { assignments: { with: { user: true } }, team: true } },
    },
  });
  if (!occurrence) throw new NotFoundError('Occurrence not found');
  return occurrence;
}

export async function updateOccurrence(id: string, input: UpdateOccurrenceInput) {
  await getOccurrence(id);
  const patch: Partial<typeof eventOccurrences.$inferInsert> = {};
  if (input.status !== undefined) patch.status = input.status;
  if (input.locationOverride !== undefined) patch.locationOverride = input.locationOverride;
  if (input.notes !== undefined) patch.notes = input.notes;
  if (input.tags !== undefined) patch.tags = input.tags;
  if (input.startAt !== undefined) patch.startAt = new Date(input.startAt);
  if (input.endAt !== undefined) patch.endAt = new Date(input.endAt);
  await db.update(eventOccurrences).set(patch).where(eq(eventOccurrences.id, id));
  return getOccurrence(id);
}

export async function addAdHocRole(occurrenceId: string, input: CreateVolunteerRoleInput) {
  await getOccurrence(occurrenceId);
  const [created] = await db
    .insert(volunteerRoles)
    .values({
      id: newId(),
      eventOccurrenceId: occurrenceId,
      teamId: input.teamId,
      name: input.name,
      slotsCount: input.slotsCount,
      stackable: input.stackable,
      sourceTemplateId: null,
    })
    .returning();
  return created;
}

/**
 * Removes one role from one date (and, via ON DELETE CASCADE, anyone assigned to it). The
 * event's role template, if any, is untouched — other dates keep the role. Used to clean up a
 * duplicate or a role that isn't needed that day.
 */
export async function deleteRole(occurrenceId: string, roleId: string) {
  const role = await db.query.volunteerRoles.findFirst({
    where: and(eq(volunteerRoles.id, roleId), eq(volunteerRoles.eventOccurrenceId, occurrenceId)),
    with: { assignments: { columns: { id: true } } },
  });
  if (!role) throw new NotFoundError('Role not found');
  await db.delete(volunteerRoles).where(eq(volunteerRoles.id, roleId));
  return { removedAssignments: role.assignments.length };
}
