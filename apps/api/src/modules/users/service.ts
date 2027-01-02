import { and, eq } from 'drizzle-orm';
import type { CreateUserInput, UpdateUserInput } from '@lhcc/shared';
import { db } from '../../db/client.js';
import { account, session, user } from '../../db/schema/auth.schema.js';
import { auth } from '../../auth/auth.js';
import { newId } from '../../lib/ids.js';
import { ownEmail, placeholderEmail } from '../../lib/contact.js';
import { BadRequestError, ConflictError, NotFoundError } from '../../lib/http-errors.js';

export async function listUsers() {
  return db.query.user.findMany({ orderBy: (u, { asc }) => [asc(u.name)] });
}

export async function getUser(id: string) {
  const found = await db.query.user.findFirst({ where: eq(user.id, id) });
  if (!found) throw new NotFoundError('User not found');
  return found;
}

async function assertEmailFree(email: string, exceptId?: string) {
  const existing = await db.query.user.findFirst({ where: eq(user.email, email) });
  if (existing && existing.id !== exceptId) {
    throw new ConflictError(
      `${existing.name} already uses ${email}. For a child who shares it, leave their email blank and enter it as the parent's email.`,
    );
  }
}

export async function createUser(input: CreateUserInput) {
  const parentEmail = input.parentEmail?.toLowerCase() ?? null;
  let email = input.email?.toLowerCase();
  // Typing the parent's address in both boxes means the child doesn't have one of their own.
  if (email && email === parentEmail) email = undefined;
  if (input.password && !email) throw new BadRequestError('A password needs the person’s own email.');
  if (email) await assertEmailFree(email);

  // emailVerified: true on both branches below — an admin typing in this email IS the
  // verification. This also matters for a later Google sign-in against the same email:
  // better-auth's account linking (see auth.ts) additionally requires the *existing*
  // local user to already be emailVerified before it'll link a new provider to it
  // (`requireLocalEmailVerified`, defaults to true) — leaving this false here would
  // permanently deadlock that flow, since the row can only become verified *by*
  // linking, which is blocked *because* it isn't verified yet.
  if (input.password && email) {
    const result = await auth.api.signUpEmail({
      body: { email, password: input.password, name: input.name },
    });
    const [updated] = await db
      .update(user)
      .set({ role: input.role, phone: input.phone ?? null, parentEmail, emailVerified: true })
      .where(eq(user.id, result.user.id))
      .returning();
    return updated;
  }

  // No password set — admin is inviting a volunteer who will sign in with Google
  // against this email later; better-auth's trusted-provider account linking
  // (see auth.ts) attaches their Google account to this row on first sign-in.
  const now = new Date();
  const id = newId();
  const [created] = await db
    .insert(user)
    .values({
      id,
      name: input.name,
      email: email ?? placeholderEmail(id),
      parentEmail,
      emailVerified: true,
      role: input.role,
      phone: input.phone ?? null,
      active: true,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  return created;
}

export async function updateUser(id: string, input: UpdateUserInput) {
  const current = await getUser(id);
  const { email: emailInput, parentEmail: parentInput, ...rest } = input;

  const parentEmail = parentInput === undefined ? current.parentEmail : (parentInput?.toLowerCase() ?? null);
  const currentOwn = ownEmail(current.email)?.toLowerCase() ?? null;
  let nextOwn = emailInput === undefined ? currentOwn : (emailInput?.toLowerCase() ?? null);
  if (nextOwn === parentEmail) nextOwn = null;

  if (!nextOwn && !parentEmail) {
    throw new BadRequestError('This person needs an email of their own or a parent’s email.');
  }

  let email: string | undefined;
  if (nextOwn !== currentOwn) {
    // An adult's sign-in address stays fixed. Only a child's (or a missing one) can change here.
    if (currentOwn && !current.parentEmail && !parentEmail) {
      throw new BadRequestError("This person's email can't be changed.");
    }
    if (nextOwn) await assertEmailFree(nextOwn, id);
    email = nextOwn ?? placeholderEmail(id);
  }

  const [updated] = await db
    .update(user)
    .set({ ...rest, parentEmail, ...(email ? { email } : {}), updatedAt: new Date() })
    .where(eq(user.id, id))
    .returning();

  // Taking an address away (it was really the parent's) also ends the sign-ins tied to it.
  if (currentOwn && email && !nextOwn) {
    await db.delete(session).where(eq(session.userId, id));
    await db.delete(account).where(eq(account.userId, id));
  }
  return updated;
}

/** First names of the active children who list `email` as their parent's. */
export async function listChildNames(email: string) {
  const own = ownEmail(email);
  if (!own) return [];
  const children = await db.query.user.findMany({
    where: and(eq(user.parentEmail, own.toLowerCase()), eq(user.active, true)),
    orderBy: (u, { asc }) => [asc(u.name)],
  });
  return children.map((c) => c.name.split(' ')[0] || c.name);
}

export async function markTourSeen(id: string) {
  const [updated] = await db.update(user).set({ tourSeenAt: new Date() }).where(eq(user.id, id)).returning();
  return updated;
}

export async function deleteUser(id: string, requestingUserId: string) {
  if (id === requestingUserId) {
    throw new BadRequestError("You can't delete your own account.");
  }
  await getUser(id);

  try {
    await db.delete(user).where(eq(user.id, id));
  } catch (err) {
    // Most FKs to user.id cascade (assignments, availability, team_memberships, sessions), but
    // a few "who did this" audit columns deliberately don't (events.createdBy,
    // assignments.assignedByUserId, schedule_notification_batches.sentByUserId) — SQLite raises
    // a foreign key constraint error rather than silently orphaning that history.
    if (err instanceof Error && 'code' in err && err.code === 'SQLITE_CONSTRAINT_FOREIGNKEY') {
      throw new ConflictError(
        "Can't delete this user — they have history elsewhere in the app (created an event, " +
          'assigned a volunteer, or sent a notification). Set them to inactive instead to remove ' +
          "their access without losing that history.",
      );
    }
    throw err;
  }
}
