import { addMonths, differenceInCalendarDays, format } from 'date-fns';
import { eq, and, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { user } from '../db/schema/auth.schema.js';
import { availabilityReminderCycles, availabilityReminderSends } from '../db/schema/core.schema.js';
import { getAnsweringTeamNames, getUnsetAvailabilityDates, type AvailabilityGap } from '../modules/scheduling/availabilityGaps.js';
import { sendMail } from '../lib/mailer.js';
import { groupByAddress, isOwnAddress, type Contactable } from '../lib/contact.js';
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

type Person = Contactable & { id: string; name: string };
interface PersonWithGaps {
  u: Person;
  gaps: AvailabilityGap[];
}
type DueReminder = PersonWithGaps & { beforeSend?: () => Promise<unknown> };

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

/** One volunteer's question, dates and buttons. `isSelf` is false when a parent is reading about their child. */
async function buildPersonSection(u: Person, gaps: AvailabilityGap[], isSelf: boolean) {
  const token = await createResponseToken(u.id);
  const name = u.name.split(' ')[0] || u.name;

  const byDate = new Map<string, string[]>();
  for (const g of gaps) {
    const date = toAppDateKey(g.startAt);
    const names = byDate.get(date) ?? [];
    if (!names.includes(g.eventName)) names.push(g.eventName);
    byDate.set(date, names);
  }
  const dates = [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b));
  const teamNames = await getAnsweringTeamNames(u.id);
  const owner = isSelf ? 'Your' : `${name}’s`;
  const teamsHeading = `${owner} ${teamNames.length > 1 ? 'teams' : 'team'}`;
  const chooseLink = appUrl(`/respond?t=${token}`);
  const allDates = dates.map(([d]) => d).join(',');
  const answerLink = (status: 'available' | 'unavailable') => appUrl(`/respond?t=${token}&d=${allDates}&s=${status}`);
  const label = (date: string) => format(new Date(`${date}T12:00:00Z`), 'EEEE, MMMM d');
  const several = dates.length > 1;

  const subjectOfQuestion = isSelf ? 'you' : name;
  const question = `Will ${subjectOfQuestion} be in church on ${several ? 'these dates' : 'this date'}?`;
  const available = isSelf ? "I'm available" : `${name} is available`;
  const actions = several
    ? [
        { href: answerLink('available'), text: `${available} on all of these`, icon: '✓ ', variant: 'success' as const },
        { href: chooseLink, text: 'Choose which dates', icon: '', variant: 'secondary' as const },
      ]
    : [
        { href: answerLink('available'), text: available, icon: '✓ ', variant: 'success' as const },
        {
          href: answerLink('unavailable'),
          text: isSelf ? "I'm not available" : `${name} is not available`,
          icon: '✗ ',
          variant: 'secondary' as const,
        },
      ];
  const editText = `Edit ${isSelf ? 'my' : `${name}’s`} availability`;

  const teamsHtml =
    teamNames.length > 0
      ? `<div style="margin:0 0 16px;padding:12px 16px;background:#e8f3fb;border-left:5px solid ${emailColors.primary};border-radius:8px"><div style="font-size:14px;color:${emailColors.muted}">${escapeHtml(teamsHeading)}</div><div style="font-size:21px;font-weight:bold">${teamNames.map(escapeHtml).join('<br>')}</div></div>`
      : '';
  const rows = dates
    .map(
      ([date, names]) =>
        `<tr><td style="padding:12px 0;border-top:1px solid ${emailColors.border}"><div style="font-weight:bold;font-size:18px">${escapeHtml(label(date))}</div><div style="color:${emailColors.muted};font-size:15px">${escapeHtml(names.join(', '))}</div></td></tr>`,
    )
    .join('');
  const datesHtml =
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>` +
    `<div style="margin:6px 0 8px;padding-top:14px;border-top:1px solid ${emailColors.border}">${actions.map((a) => `<div style="margin-bottom:8px">${emailButton(a.href, `${a.icon}${a.text}`, a.variant)}</div>`).join('')}</div>`;

  const textLines = [
    ...(teamNames.length > 0 ? [`${teamsHeading}: ${teamNames.join(', ')}`, ''] : []),
    ...dates.map(([date, names]) => `${label(date)} (${names.join(', ')})`),
    '',
    ...actions.map((a) => `${a.text}: ${a.href}`),
  ];

  return { name, question, teamsHtml, datesHtml, textLines, editText, editLink: chooseLink };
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
 *
 * `people` are the volunteers with unanswered dates who are reached at `address`: usually just
 * the person themselves, but a parent's email also covers their children (lib/contact.ts). Each
 * gets their own section, teams and buttons, so one email answers for the whole family.
 */
async function renderReminderEmail(address: string, people: PersonWithGaps[]) {
  // The person whose address this is comes first.
  const household = [...people].sort((a, b) => Number(isOwnAddress(b.u, address)) - Number(isOwnAddress(a.u, address)));
  const owner = isOwnAddress(household[0].u, address) ? household[0].u : null;
  const justMe = owner !== null && household.length === 1;
  const sections = await Promise.all(household.map((p) => buildPersonSection(p.u, p.gaps, p.u === owner)));

  const greeting = `Hi ${owner ? owner.name.split(' ')[0] || owner.name : 'there'},`;
  const replyNote = 'Please use the buttons above.';
  const editPrompt = 'Want to change an answer later, or look further ahead?';
  const stopNote = owner
    ? 'You can stop these reminders from the Availability page after signing in.'
    : 'To stop these reminders, ask the church office.';
  const expiryNote = `These buttons are just for ${justMe ? 'you' : 'your family'} and work for ${RESPONSE_TOKEN_TTL_DAYS} days. ${stopNote}`;
  const editHtml = (s: (typeof sections)[number]) => `<div>${emailButton(s.editLink, s.editText, 'primary')}</div>`;
  const replyHtml = `<p style="margin:20px 0 0;padding:12px 14px;background:#fdf1d6;border-radius:8px;font-size:15px"><strong>${replyNote}</strong> Replying to this email does not update the schedule.</p>`;

  const body = justMe
    ? sections[0].teamsHtml +
      `<p style="margin:0 0 16px"><strong>${escapeHtml(sections[0].question)}</strong> Tap a button below to answer — no password needed.</p>` +
      sections[0].datesHtml +
      replyHtml +
      `<p style="margin:20px 0 6px;font-size:15px">${editPrompt}</p>` +
      editHtml(sections[0])
    : `<p style="margin:0 0 16px">Tap the buttons below to answer — no password needed.</p>` +
      sections
        .map(
          (s) =>
            `<div style="margin:0 0 24px;padding-top:16px;border-top:3px solid ${emailColors.border}"><p style="margin:0 0 12px;font-size:20px"><strong>${escapeHtml(s.question)}</strong></p>` +
            s.teamsHtml +
            s.datesHtml +
            editHtml(s) +
            `</div>`,
        )
        .join('') +
      replyHtml;

  const html = emailLayout(
    `<p style="margin:0 0 12px">${escapeHtml(greeting)}</p>` +
      body +
      `<p style="margin:16px 0 0;font-size:13px;color:${emailColors.muted}">${expiryNote}</p>`,
  );

  const text = [
    greeting,
    '',
    'Open a link below to answer — no password needed.',
    '',
    ...sections.flatMap((s) => [s.question, '', ...s.textLines, `${s.editText}: ${s.editLink}`, '']),
    'Please use the links above. Replying to this email does not update the schedule.',
  ].join('\n');

  const who = owner && household.length === 1 ? 'you' : household.length === 1 ? sections[0].name : 'your family';
  return { subject: `Will ${who} be in church? Tap to answer`, html, text };
}

/**
 * Sends one email per address covering everyone in `due` who is reached there. `beforeSend` runs
 * once per volunteer, ahead of the first email that mentions them.
 */
async function sendReminderEmails(due: DueReminder[]) {
  const recorded = new Set<string>();
  for (const [address, group] of groupByAddress(due, (d) => d.u)) {
    const people = [...new Map(group.map((d) => [d.u.id, d])).values()];
    for (const d of group) {
      await d.beforeSend?.();
      d.beforeSend = undefined;
      recorded.add(d.u.id);
    }
    await sendMail({ to: address, ...(await renderReminderEmail(address, people)) });
  }
  return recorded.size;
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

  // Collected first and sent together, so a family gets one email.
  const due: DueReminder[] = [];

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

      due.push({
        u,
        gaps,
        beforeSend: () =>
          db.insert(availabilityReminderCycles).values({
            id: newId(),
            userId: u.id,
            cycleMonth,
            remindersSent: 1,
            lastSentAt: today,
          }),
      });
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
    due.push({
      u: cycle.user,
      gaps,
      beforeSend: () =>
        db
          .update(availabilityReminderCycles)
          .set({ remindersSent, lastSentAt: today, exhaustedAt: exhausted ? today : null })
          .where(eq(availabilityReminderCycles.id, cycle.id)),
    });
    result.followupsSent++;
    if (exhausted) result.exhausted++;
  }

  await sendReminderEmails(due);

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
  const due: DueReminder[] = [];
  for (const u of activeUsers) {
    const gaps = await getUnsetAvailabilityDates(u.id, today, windowEnd);
    if (gaps.length > 0) due.push({ u, gaps });
  }
  // Counts volunteers reminded, not emails: a parent's one email can cover several.
  const remindersSent = await sendReminderEmails(due);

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
