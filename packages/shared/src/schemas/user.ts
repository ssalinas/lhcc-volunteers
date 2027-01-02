import { z } from 'zod';
import { idSchema, userRoleEnum } from './common.js';

export const userSummarySchema = z.object({
  id: idSchema,
  name: z.string(),
  /** Null for a child who doesn't have an address of their own yet. */
  email: z.string().email().nullable(),
  /** Set for a child: emails about them also go to this address. */
  parentEmail: z.string().email().nullable().optional(),
  role: userRoleEnum,
  active: z.boolean(),
  phone: z.string().nullable().optional(),
  receiveAvailabilityReminders: z.boolean(),
  welcomeEmailSentAt: z.string().datetime().nullable().optional(),
  tourSeenAt: z.string().datetime().nullable().optional(),
  /** Only on /api/me: first names of the children whose emails come to this person. */
  childNames: z.array(z.string()).optional(),
});
export type UserSummary = z.infer<typeof userSummarySchema>;

export const createUserSchema = z
  .object({
    name: z.string().min(1),
    email: z.string().email().optional(),
    parentEmail: z.string().email().optional(),
    role: userRoleEnum.default('volunteer'),
    phone: z.string().optional(),
    password: z.string().min(8).optional(),
  })
  .refine((u) => u.email || u.parentEmail, { message: 'Enter an email, or a parent’s email for a child', path: ['email'] })
  .refine((u) => !u.password || u.email, { message: 'A password needs the person’s own email', path: ['password'] });
export type CreateUserInput = z.infer<typeof createUserSchema>;

export const updateUserSchema = z.object({
  name: z.string().min(1).optional(),
  email: z.string().email().nullable().optional(),
  parentEmail: z.string().email().nullable().optional(),
  role: userRoleEnum.optional(),
  active: z.boolean().optional(),
  phone: z.string().nullable().optional(),
  receiveAvailabilityReminders: z.boolean().optional(),
});
export type UpdateUserInput = z.infer<typeof updateUserSchema>;

export const updateMyPreferencesSchema = z.object({
  receiveAvailabilityReminders: z.boolean(),
});
export type UpdateMyPreferencesInput = z.infer<typeof updateMyPreferencesSchema>;

export const sendWelcomeEmailResultSchema = z.object({ sentAt: z.string().datetime() });
export type SendWelcomeEmailResult = z.infer<typeof sendWelcomeEmailResultSchema>;

/** Public: which sign-in methods the login page should offer (depends on server config). */
export const loginOptionsSchema = z.object({ emailLink: z.boolean(), google: z.boolean() });
export type LoginOptions = z.infer<typeof loginOptionsSchema>;
