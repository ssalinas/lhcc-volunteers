import { addMonths, differenceInCalendarDays, format } from 'date-fns';
import { eq, and, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { user } from '../db/schema/auth.schema.js';
import { availabilityReminderCycles, availabilityReminderSends } from '../db/schema/core.schema.js';
import { getAnsweringTeamNames, getUnsetAvailabilityDates, type AvailabilityGap } from '../modules/scheduling/availabilityGaps.js';
import { sendMail } from '../lib/mailer.js';
import { newId } from '../lib/ids.js';
import { createResponseToken, pruneExpiredResponseTokens, RESPONSE_TOKEN_TTL_DAYS } from '../lib/responseTokens.js';
import { appUrl, emailButton, emailColors, emailLayout, escapeHtml } from '../lib/emailLayout.js';
import { toAppDateKey } from '../lib/dates.js';
import { isAvailabilityRemindersAutomaticEnabled } from '../lib/settings.js';

const WINDOW_MONTHS = 2;
const MANUAL_WINDOW_MONTHS = 1;
const FOLLOWUP_INTERVAL_DAYS = 2;
const MAX_REMINDERS = 4;
// Self-healing proxy for "end of month": the real guard against double-kickoff is "no cycle
// row exists yet this cycleMonth" (enforced by a unique index), so a missed run on the exact
// last day still catches on a later day within the same month.
const KICKOFF_DAY_OF_MONTH = 25;

interface ReminderLogger {
  info: (obj: Record<string, unknown>, msg: string) => void;
  error?: (obj: unknown, msg: string) => void;
}

export interface ReminderCycleResult {
  kickoffsSent: number;
  followupsSent: number;
  resolved: number;
  exhausted: number;
  /** True when an admin has turned automatic reminders off (Reminders page), so nothing was sent. */
  skipped: boolean;
}

/**
 * The dates are listed without their own buttons: per-date "can / can't" pairs confused people
 * (after tapping one, they couldn't work out how to give the other answer for another date). With
 * several dates there's one "available on all of these" button and one that opens the response
 * page to answer date by date; with a single date, the two answers. All links carry a fresh
 * login-free token (lib/responseTokens.ts), so answering never requires signing in. Volunteers
 * were replying to the old single-link email instead of clicking through to a page that needed a
 * login; the reply-doesn't-count note is there for the same reason. Buttons never save on click,
 * because email security scanners "visit" every link in a message.
 *
 * The person's teams sit in a box above the question so they know what they're answering for.
 * "Edit my availability" opens the same login-free page, so it works for someone who can't sign
 * in; once the token expires, that page's "Sign in" leads to the Availability page.
 *
 * Wording avoids "serve", which some volunteers read as serving communion.
 */
async function renderReminderEmail(u: { id: string; name: string }, gaps: AvailabilityGap[]) {
  const token = await createResponseToken(u.id);
  const firstName = u.name.split(' ')[0] || u.name;

  const byDate = new Map<string, string[]>();
  for (const g of gaps) {
    const date = toAppDateKey(g.startAt);
    const names = byDate.get(date) ?? [];
    if (!names.includes(g.eventName)) names.push(g.eventName);
    byDate.set(date, names);
  }
  const dates = [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b));
  const teamNames = await getAnsweringTeamNames(u.id);
  const teamsHeading = teamNames.length > 1 ? 'Your teams' : 'Your team';
  const chooseLink = appUrl(`/respond?t=${token}`);
  const allDates = dates.map(([d]) => d).join(',');
  const answerLink = (status: 'available' | 'unavailable') => appUrl(`/respond?t=${token}&d=${allDates}&s=${status}`);
  const label = (date: string) => format(new Date(`${date}T12:00:00Z`), 'EEEE, MMMM d');
  const several = dates.length > 1;

  const question = several ? 'Will you be in church on these dates?' : 'Will you be in church on this date?';
  const actions = several
    ? [
        { href: answerLink('available'), text: "I'm available on all of these", icon: '✓ ', variant: 'success' as const },
        { href: chooseLink, text: 'Choose which dates', icon: '', variant: 'secondary' as const },
      ]
    : [
        { href: answerLink('available'), text: "I'm available", icon: '✓ ', variant: 'success' as const },
        { href: answerLink('unavailable'), text: "I'm not available", icon: '✗ ', variant: 'secondary' as const },
      ];

  const rows = dates
    .map(
      ([date, names]) =>
        `<tr><td style="padding:12px 0;border-top:1px solid ${emailColors.border}"><div style="font-weight:bold;font-size:18px">${escapeHtml(label(date))}</div><div style="color:${emailColors.muted};font-size:15px">${escapeHtml(names.join(', '))}</div></td></tr>`,
    )
    .join('');

  const html = emailLayout(
    `<p style="margin:0 0 12px">Hi ${escapeHtml(firstName)},</p>` +
      (teamNames.length > 0
        ? `<div style="margin:0 0 16px;padding:12px 16px;background:#e8f3fb;border-left:5px solid ${emailColors.primary};border-radius:8px"><div style="font-size:14px;color:${emailColors.muted}">${teamsHeading}</div><div style="font-size:21px;font-weight:bold">${teamNames.map(escapeHtml).join('<br>')}</div></div>`
        : '') +
      `<p style="margin:0 0 16px"><strong>${question}</strong> Tap a button below to answer — no password needed.</p>` +
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>` +
      `<div style="margin:6px 0 8px;padding-top:14px;border-top:1px solid ${emailColors.border}">${actions.map((a) => `<div style="margin-bottom:8px">${emailButton(a.href, `${a.icon}${a.text}`, a.variant)}</div>`).join('')}</div>` +
      `<p style="margin:20px 0 0;padding:12px 14px;background:#fdf1d6;border-radius:8px;font-size:15px"><strong>Please use the buttons above.</strong> Replying to this email does not update the schedule.</p>` +
      `<p style="margin:20px 0 6px;font-size:15px">Want to change an answer later, or look further ahead?</p>` +
      `<div>${emailButton(chooseLink, 'Edit my availability', 'primary')}</div>` +
      `<p style="margin:16px 0 0;font-size:13px;color:${emailColors.muted}">These buttons are just for you and work for ${RESPONSE_TOKEN_TTL_DAYS} days. You can stop these reminders from the Availability page after signing in.</p>`,
  );

  const text = [
    `Hi ${firstName},`,
    '',
    ...(teamNames.length > 0 ? [`${teamsHeading}: ${teamNames.join(', ')}`, ''] : []),
    `${question} Open a link below to answer — no password needed.`,
    '',
    ...dates.map(([date, names]) => `${label(date)} (${names.join(', ')})`),
    '',
    ...actions.map((a) => `${a.text}: ${a.href}`),
    '',
    'Please use the links above. Replying to this email does not update the schedule.',
    '',
    `Edit my availability: ${chooseLink}`,
  ].join('\n');

  return { subject: 'Will you be in church? Tap to answer', html, text };
}

/**
 * Runs daily. Kickoff phase (day-of-month >= 25): starts a new cycle + sends reminder #1 for
 * any active user with no open cycle this month who has unset availability dates in the next
 * 2 months. Followup phase: for every open cycle due (lastSentAt >= 2 days ago, remindersSent
 * < 4), re-scans gaps fresh — resolves if empty, else sends the next reminder and marks
 * exhausted on the 4th if gaps remain. State-driven throughout: a missed run or restart just
 * resumes from what's stored, no in-memory tracking.
 */
export async function runAvailabilityReminderCycle(logger?: ReminderLogger): Promise<ReminderCycleResult> {
  const today = new Date();
  const windowEnd = addMonths(today, WINDOW_MONTHS);
  // Eastern calendar date, not the server clock's, so the month boundary / day-25 kickoff match the church's calendar.
  const todayKey = toAppDateKey(today);
  const cycleMonth = todayKey.slice(0, 7);
  const dayOfMonth = Number(todayKey.slice(8, 10));

  const result: ReminderCycleResult = { kickoffsSent: 0, followupsSent: 0, resolved: 0, exhausted: 0, skipped: false };
  await pruneExpiredResponseTokens();

  // Admins can pause the automatic schedule from /admin/reminders. Checked here rather than in
  // server.ts's cron callback so anything that runs the cycle respects it. While paused, cycles
  // simply don't advance; "Send now" (sendAvailabilityRemindersNow) still works.
  if (!(await isAvailabilityRemindersAutomaticEnabled())) {
    logger?.info({}, 'Automatic availability reminders are turned off; skipping cycle');
    return { ...result, skipped: true };
  }

  if (dayOfMonth >= KICKOFF_DAY_OF_MONTH) {
    const activeUsers = await db.query.user.findMany({
      where: and(eq(user.active, true), eq(user.receiveAvailabilityReminders, true)),
    });
    const existingCycles = await db.query.availabilityReminderCycles.findMany({
      where: eq(availabilityReminderCycles.cycleMonth, cycleMonth),
    });
    const usersWithCycle = new Set(existingCycles.map((c) => c.userId));

    for (const u of activeUsers) {
      if (usersWithCycle.has(u.id)) continue;
      const gaps = await getUnsetAvailabilityDates(u.id, today, windowEnd);
      if (gaps.length === 0) continue;

      await db.insert(availabilityReminderCycles).values({
        id: newId(),
        userId: u.id,
        cycleMonth,
        remindersSent: 1,
        lastSentAt: today,
      });
      await sendMail({ to: u.email, ...(await renderReminderEmail(u, gaps)) });
      result.kickoffsSent++;
    }
  }

  const openCycles = await db.query.availabilityReminderCycles.findMany({
    where: and(isNull(availabilityReminderCycles.resolvedAt), isNull(availabilityReminderCycles.exhaustedAt)),
    with: { user: true },
  });

  for (const cycle of openCycles) {
    if (!cycle.user.active || !cycle.user.receiveAvailabilityReminders) continue;
    if (!cycle.lastSentAt || cycle.remindersSent >= MAX_REMINDERS) continue;
    if (differenceInCalendarDays(today, cycle.lastSentAt) < FOLLOWUP_INTERVAL_DAYS) continue;

    const gaps = await getUnsetAvailabilityDates(cycle.userId, today, windowEnd);
    if (gaps.length === 0) {
      await db
        .update(availabilityReminderCycles)
        .set({ resolvedAt: today })
        .where(eq(availabilityReminderCycles.id, cycle.id));
      result.resolved++;
      continue;
    }

    const remindersSent = cycle.remindersSent + 1;
    const exhausted = remindersSent >= MAX_REMINDERS;
    await db
      .update(availabilityReminderCycles)
      .set({ remindersSent, lastSentAt: today, exhaustedAt: exhausted ? today : null })
      .where(eq(availabilityReminderCycles.id, cycle.id));
    await sendMail({ to: cycle.user.email, ...(await renderReminderEmail(cycle.user, gaps)) });
    result.followupsSent++;
    if (exhausted) result.exhausted++;
  }

  const totalSent = result.kickoffsSent + result.followupsSent;
  if (totalSent > 0) {
    await db.insert(availabilityReminderSends).values({ id: newId(), remindersSent: totalSent, triggeredBy: 'cron' });
  }

  logger?.info({ ...result }, 'Availability reminder cycle complete');
  return result;
}

/**
 * Ad-hoc, admin-triggered nudge — independent of the monthly cycle above (doesn't read or
 * write `availability_reminder_cycles`, so it can't perturb the automated cadence/counts).
 * Sends to every active user with unset availability dates in the next month.
 */
export async function sendAvailabilityRemindersNow(logger?: ReminderLogger): Promise<{ remindersSent: number }> {
  const today = new Date();
  const windowEnd = addMonths(today, MANUAL_WINDOW_MONTHS);

  const activeUsers = await db.query.user.findMany({
    where: and(eq(user.active, true), eq(user.receiveAvailabilityReminders, true)),
  });
  let remindersSent = 0;
  for (const u of activeUsers) {
    const gaps = await getUnsetAvailabilityDates(u.id, today, windowEnd);
    if (gaps.length === 0) continue;
    await sendMail({ to: u.email, ...(await renderReminderEmail(u, gaps)) });
    remindersSent++;
  }

  if (remindersSent > 0) {
    await db.insert(availabilityReminderSends).values({ id: newId(), remindersSent, triggeredBy: 'manual' });
  }

  logger?.info({ remindersSent }, 'Manual availability reminder send complete');
  return { remindersSent };
}

/** Most recent non-empty send (cron or manual), for admin visibility. */
export async function getLastAvailabilityReminderSend() {
  const [last] = await db.query.availabilityReminderSends.findMany({
    orderBy: (t, { desc }) => [desc(t.sentAt)],
    limit: 1,
  });
  return last ?? null;
}
