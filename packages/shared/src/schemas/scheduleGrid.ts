import { z } from 'zod';
import { assignmentStatusEnum, availabilityStatusEnum, idSchema } from './common.js';

// ---------- Batch Schedule spreadsheet: one recurring event, dates × roles ----------

export const scheduleGridAssignmentSchema = z.object({
  id: idSchema,
  userId: idSchema,
  userName: z.string(),
  status: assignmentStatusEnum,
  /** The assignee's own answer for this date (Eastern date key) — null = hasn't answered. */
  availability: availabilityStatusEnum.nullable(),
  /** The assignee's note for this date. */
  availabilityComment: z.string().nullable(),
});
export type ScheduleGridAssignment = z.infer<typeof scheduleGridAssignmentSchema>;

export const scheduleGridRoleSchema = z.object({
  id: idSchema,
  name: z.string(),
  teamId: idSchema,
  teamName: z.string(),
  slotsCount: z.number().int().positive(),
  stackable: z.boolean(),
  /** From the role's template, for stable row order; null for one-date-only roles. */
  sortOrder: z.number().int().nullable(),
  /** Non-declined assignments only (declined ones free the slot). */
  assignments: z.array(scheduleGridAssignmentSchema),
});
export type ScheduleGridRole = z.infer<typeof scheduleGridRoleSchema>;

export const scheduleGridSchema = z.object({
  event: z.object({ id: idSchema, name: z.string(), tags: z.array(z.string()) }),
  occurrences: z.array(
    z.object({
      id: idSchema,
      startAt: z.string().datetime(),
      dateTags: z.array(z.string()),
      roles: z.array(scheduleGridRoleSchema),
    }),
  ),
});
export type ScheduleGrid = z.infer<typeof scheduleGridSchema>;
