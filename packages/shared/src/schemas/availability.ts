import { z } from 'zod';
import { availabilityStatusEnum, idSchema } from './common.js';

export const availabilityEntrySchema = z.object({
  id: idSchema,
  userId: idSchema,
  startDate: z.string().date(),
  endDate: z.string().date(),
  status: availabilityStatusEnum,
  /** Volunteer's own note for the date, e.g. "have to leave early". */
  comment: z.string().nullable(),
  createdAt: z.string().datetime(),
});
export type AvailabilityEntry = z.infer<typeof availabilityEntrySchema>;

// Availability is set per specific upcoming date (checkbox-style), not a freeform
// date range — this keeps "available" / "unavailable" / "hasn't responded" distinguishable.
export const setAvailabilityStatusSchema = z.object({
  status: availabilityStatusEnum,
});
export type SetAvailabilityStatusInput = z.infer<typeof setAvailabilityStatusSchema>;

export const AVAILABILITY_COMMENT_MAX = 200;

/** A note can only be attached to a date that already has an answer; an empty string removes it. */
export const setAvailabilityCommentSchema = z.object({
  comment: z.string().trim().max(AVAILABILITY_COMMENT_MAX),
});
export type SetAvailabilityCommentInput = z.infer<typeof setAvailabilityCommentSchema>;
