import { and, eq, gte, inArray, lt } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { availability, eventOccurrences, events } from '../../db/schema/core.schema.js';
import { NotFoundError } from '../../lib/http-errors.js';
import { toAppDateKey } from '../../lib/dates.js';

type Status = 'available' | 'unavailable';

/** Looks up each user's answer for each date; key = `${userId}|${YYYY-MM-DD}`. */
export async function loadAvailabilityLookup(userIds: string[]) {
  const rows = userIds.length ? await db.query.availability.findMany({ where: inArray(availability.userId, userIds) }) : [];
  return (userId: string, date: string): { status: Status | null; comment: string | null } => {
    const covering = rows.filter((a) => a.userId === userId && a.startDate <= date && date <= a.endDate);
    const answer = covering.find((a) => a.status === 'unavailable') ?? covering[0];
    return { status: (answer?.status ?? null) as Status | null, comment: answer?.comment ?? null };
  };
}

/**
 * Everything the Batch Schedule spreadsheet needs for one event in one query: every non-canceled
 * occurrence in [from, to), each role (with its template's sortOrder for stable row order), and
 * each non-declined assignee with their own availability answer for that date.
 */
export async function getScheduleGrid(eventId: string, from: Date, to: Date) {
  const event = await db.query.events.findFirst({ where: eq(events.id, eventId) });
  if (!event) throw new NotFoundError('Event not found');

  const occurrences = await db.query.eventOccurrences.findMany({
    where: and(eq(eventOccurrences.eventId, eventId), gte(eventOccurrences.startAt, from), lt(eventOccurrences.startAt, to)),
    orderBy: (o, { asc }) => [asc(o.startAt)],
    with: { roles: { with: { team: true, sourceTemplate: true, assignments: { with: { user: true } } } } },
  });
  const live = occurrences.filter((o) => o.status !== 'canceled');

  const userIds = [...new Set(live.flatMap((o) => o.roles.flatMap((r) => r.assignments.map((a) => a.userId))))];
  const answerFor = await loadAvailabilityLookup(userIds);

  return {
    event: { id: event.id, name: event.name, tags: event.tags },
    occurrences: live.map((o) => {
      const date = toAppDateKey(o.startAt);
      return {
        id: o.id,
        startAt: o.startAt.toISOString(),
        dateTags: o.tags,
        roles: o.roles.map((r) => ({
          id: r.id,
          name: r.name,
          teamId: r.teamId,
          teamName: r.team.name,
          slotsCount: r.slotsCount,
          stackable: r.stackable,
          sortOrder: r.sourceTemplate?.sortOrder ?? null,
          assignments: r.assignments
            .filter((a) => a.status !== 'declined')
            .sort((a, b) => a.assignedAt.getTime() - b.assignedAt.getTime())
            .map((a) => ({
              id: a.id,
              userId: a.userId,
              userName: a.user.name,
              status: a.status,
              availability: answerFor(a.userId, date).status,
              availabilityComment: answerFor(a.userId, date).comment,
            })),
        })),
      };
    }),
  };
}
