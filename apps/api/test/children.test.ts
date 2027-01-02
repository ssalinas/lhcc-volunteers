import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { as, clearMail, makeEvent, makeTeam, makeUser, sentMail, setupApp, signIn, type App } from './helpers.js';
import { sendAvailabilityRemindersNow } from '../src/jobs/sendAvailabilityReminders.js';
import { sendScheduleNotifications } from '../src/modules/scheduleNotifications/service.js';
import { createUser, updateUser } from '../src/modules/users/service.js';

let app: App;
type User = Awaited<ReturnType<typeof createUser>>;
let admin: User, parent: User, young: User, teen: User;
let occurrenceId: string;

const child = (name: string, email?: string) =>
  createUser({ name, email, parentEmail: parent.email, role: 'volunteer' });
const mailTo = (address: string) => sentMail().filter((m) => m.to === address);

beforeAll(async () => {
  app = await setupApp();
  admin = await makeUser('Ada Admin', { role: 'admin' });
  parent = await makeUser('Dana Parent');
  young = await child('Sam Young');
  teen = await child('Alex Teen', 'alex@example.com');
  const team = await makeTeam('Sound', [parent, young, teen]);
  occurrenceId = (await makeEvent(admin.id, team.id, 12)).occurrenceId;
});

beforeEach(() => clearMail());

describe('child volunteers', () => {
  it('sends a parent one reminder with buttons for each family member', async () => {
    await sendAvailabilityRemindersNow();

    expect(mailTo(parent.email)).toHaveLength(1);
    const [family] = mailTo(parent.email);
    for (const label of ['Edit my availability', 'Edit Sam’s availability', 'Edit Alex’s availability']) {
      expect(family.html).toContain(label);
    }
    // The teen has an address too, and gets only their own dates there.
    expect(mailTo('alex@example.com')).toHaveLength(1);
    expect(mailTo('alex@example.com')[0].html).not.toContain('Sam');
  });

  it('never emails the placeholder address', async () => {
    await sendAvailabilityRemindersNow();
    await sendScheduleNotifications([occurrenceId], admin.id);

    expect(sentMail().map((m) => m.to).filter((to) => to.endsWith('.invalid'))).toEqual([]);
    expect(mailTo(parent.email)).toHaveLength(2);
    expect(mailTo('alex@example.com')).toHaveLength(2);
  });

  it('lets a child get their own address later, but keeps an adult’s fixed', async () => {
    await expect(updateUser(parent.id, { email: 'other@example.com' })).rejects.toThrow("can't be changed");
    await expect(updateUser(young.id, { parentEmail: null })).rejects.toThrow('needs an email');

    expect((await updateUser(young.id, { email: 'sam@example.com' })).email).toBe('sam@example.com');
  });

  it('tells a parent their children’s names on /api/me', async () => {
    const request = as(app, await signIn(app, parent.email));

    const me = (await request({ method: 'GET', url: '/api/me' })).json();

    expect(me.childNames).toEqual(['Alex', 'Sam']);
    expect(teen.parentEmail).toBe(parent.email);
  });
});
