import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';

// Tables required by better-auth (SQLite adapter via Drizzle), hand-written to match
// what `@better-auth/cli generate` would produce, extended with our own
// `additionalFields` (role, phone, active) declared in ../../auth/auth.ts.

export const user = sqliteTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: integer('email_verified', { mode: 'boolean' }).notNull().default(false),
  image: text('image'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull(),

  // --- additionalFields (app-specific profile columns) ---
  role: text('role', { enum: ['admin', 'volunteer'] })
    .notNull()
    .default('volunteer'),
  phone: text('phone'),
  active: integer('active', { mode: 'boolean' }).notNull().default(true),
  receiveAvailabilityReminders: integer('receive_availability_reminders', { mode: 'boolean' }).notNull().default(true),
  // When an admin last sent this person the "welcome to the volunteer app" email (Users page
  // button; modules/users/welcomeEmail.ts). App-only — not a better-auth additionalField.
  welcomeEmailSentAt: integer('welcome_email_sent_at', { mode: 'timestamp' }),
  // When this person finished or skipped the first-visit tour (web components/WelcomeTour.tsx).
  // Null = show it. App-only — not a better-auth additionalField.
  tourSeenAt: integer('tour_seen_at', { mode: 'timestamp' }),
  // Set for a child: volunteer emails about them also go here (lib/contact.ts). Not unique, so
  // siblings can share it. A child with no address of their own has a placeholder in `email`.
  parentEmail: text('parent_email'),
});

export const session = sqliteTable('session', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  token: text('token').notNull().unique(),
  expiresAt: integer('expires_at', { mode: 'timestamp' }).notNull(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull(),
});

export const account = sqliteTable('account', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  accountId: text('account_id').notNull(),
  providerId: text('provider_id').notNull(),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  idToken: text('id_token'),
  accessTokenExpiresAt: integer('access_token_expires_at', { mode: 'timestamp' }),
  refreshTokenExpiresAt: integer('refresh_token_expires_at', { mode: 'timestamp' }),
  scope: text('scope'),
  password: text('password'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull(),
});

export const verification = sqliteTable('verification', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: integer('expires_at', { mode: 'timestamp' }).notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' }),
  updatedAt: integer('updated_at', { mode: 'timestamp' }),
});
