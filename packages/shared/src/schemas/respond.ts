import { z } from 'zod';
import { availabilityStatusEnum, idSchema } from './common.js';

// ---------- Login-free email-link responses (/respond page, /api/respond/:token) ----------

export const respondDateSchema = z.object({
  date: z.string().date(),
  eventNames: z.array(z.string()),
  status: availabilityStatusEnum.nullable(),
  comment: z.string().nullable(),
});
export type RespondDate = z.infer<typeof respondDateSchema>;

export const respondAssignmentSchema = z.object({
  occurrenceId: idSchema,
  eventName: z.string(),
  roleName: z.string(),
  startAt: z.string().datetime(),
  location: z.string().nullable(),
  tags: z.array(z.string()),
});
export type RespondAssignment = z.infer<typeof respondAssignmentSchema>;

export const respondPageSchema = z.object({
  firstName: z.string(),
  /** The volunteer's own address; null for a child without one (who can't sign in). */
  email: z.string().nullable(),
  /** True when a parent is also emailed about this volunteer. */
  isChild: z.boolean(),
  /** The teams this person is answering for (see getAnsweringTeamNames). */
  teamNames: z.array(z.string()),
  /** Upcoming, non-declined assignments — so the email link doubles as "my schedule" without signing in. */
  assignments: z.array(respondAssignmentSchema),
  dates: z.array(respondDateSchema),
});
export type RespondPage = z.infer<typeof respondPageSchema>;

// ---------- Admin "who hasn't responded" grid ----------

export const availabilityGridSchema = z.object({
  dates: z.array(z.object({ date: z.string().date(), eventNames: z.array(z.string()), tags: z.array(z.string()) })),
  users: z.array(
    z.object({
      userId: idSchema,
      name: z.string(),
      /** Only dates where one of the user's teams is needed. Missing key = not relevant to them. */
      statuses: z.record(z.string(), availabilityStatusEnum.nullable()),
      /** Notes by date; only dates that have one. */
      comments: z.record(z.string(), z.string()),
    }),
  ),
});
export type AvailabilityGrid = z.infer<typeof availabilityGridSchema>;
