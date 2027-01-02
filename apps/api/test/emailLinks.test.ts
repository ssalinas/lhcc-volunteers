import { beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { assign, clearMail, makeEvent, makeTeam, makeUser, sentMail, setupApp, type App } from './helpers.js';
import { db } from '../src/db/client.js';
import { user } from '../src/db/schema/auth.schema.js';
import { availabilityResponseTokens } from '../src/db/schema/core.schema.js';
import { sendScheduleNotifications } from '../src/modules/scheduleNotifications/service.js';

let app: App;
let admin: Awaited<ReturnType<typeof makeUser>>;

beforeAll(async () => {
  app = await setupApp();
  admin = await makeUser('Ada Admin', { role: 'admin' });
});

const tokenIn = (html: string) => html.match(/\/respond\?t=([\w-]+)/)![1];

async function notify() {
  const [serving, benched, gone] = [
    await makeUser('Sam <Serving>'),
    await makeUser('Bo Benched'),
    await makeUser('Gus Gone', { active: false }),
  ];
  const team = await makeTeam('Greeters', [serving, benched, gone]);
  const e = await makeEvent(admin.id, team.id, 6);
  await assign(e.roleId, serving.id, admin.id);
  clearMail();
  await sendScheduleNotifications([e.occurrenceId], admin.id);
  const mailTo = (u: { email: string }) => sentMail().find((m) => m.to === u.email)!;
  return { serving, benched, gone, e, mailTo };
}

describe('schedule email', () => {
  it('goes to every active team member, and escapes names', async () => {
    const { serving, benched, gone, mailTo } = await notify();
    expect(sentMail().map((m) => m.to).sort()).toEqual([serving.email, benched.email].sort());
    expect(mailTo(serving).html).toContain("You're on the schedule:");
    expect(mailTo(benched).html).not.toContain("You're on the schedule:");
    expect(mailTo(benched).html).toContain('Sam &lt;Serving&gt;');
    expect(mailTo(gone)).toBeUndefined();
  });

  it('carries a no-login link that only reaches its own owner’s answers', async () => {
    const { serving, benched, e, mailTo } = await notify();
    const token = tokenIn(mailTo(serving).html);

    const page = await app.inject({ url: `/api/respond/${token}` });
    expect(page.json()).toMatchObject({ email: serving.email, assignments: [{ roleName: 'Greeter' }] });

    const put = await app.inject({ method: 'PUT', url: `/api/respond/${token}/dates/${e.date}`, payload: { status: 'unavailable' } });
    expect(put.statusCode).toBe(200);
    const rows = await db.query.availability.findMany();
    expect(rows.filter((r) => r.userId === serving.id).map((r) => r.status)).toEqual(['unavailable']);
    expect(rows.filter((r) => r.userId === benched.id)).toEqual([]);
  });

  it('stops working when expired or when the account is deactivated', async () => {
    const { serving, benched, mailTo } = await notify();
    await db.update(availabilityResponseTokens).set({ expiresAt: new Date(0) }).where(eq(availabilityResponseTokens.userId, serving.id));
    await db.update(user).set({ active: false }).where(eq(user.id, benched.id));
    for (const u of [serving, benched]) {
      expect((await app.inject({ url: `/api/respond/${tokenIn(mailTo(u).html)}` })).statusCode).toBe(404);
    }
  });
});

describe('sign-in link', () => {
  const request = (email: string) =>
    app.inject({
      method: 'POST',
      url: '/api/auth/sign-in/magic-link',
      headers: { origin: 'http://localhost:3000' },
      payload: { email, callbackURL: '/' },
    });

  it('is emailed to real accounts only, and signs them in once', async () => {
    const person = await makeUser('Lena Link');
    clearMail();
    expect((await request('nobody@example.com')).statusCode).toBe(200);
    expect(sentMail()).toEqual([]);

    await request(person.email);
    const token = sentMail()[0].html.match(/signin-link\?token=([^&"\s]+)/)![1];
    const verify = () => app.inject({ url: `/api/auth/magic-link/verify?token=${token}&callbackURL=/` });
    expect((await verify()).cookies.some((c) => c.name.includes('session_token'))).toBe(true);
    expect((await verify()).cookies.some((c) => c.name.includes('session_token'))).toBe(false);
  });
});
