// Fills a freshly seeded server with a small church's worth of data, over the public HTTP API,
// so it keeps working against both the old and the new code in the upgrade check.
import { ADMIN, BASE_URL, VOLUNTEER } from './env.mjs';

const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

/** Signs in over the API and returns the cookies in the shape Playwright takes. */
export async function signInCookies({ email, password }) {
  const res = await fetch(`${BASE_URL}/api/auth/sign-in/email`, {
    method: 'POST',
    // A made-up client address, so setup doesn't use up the sign-in limit the tests run under.
    headers: { origin: BASE_URL, 'content-type': 'application/json', 'x-forwarded-for': `10.0.0.${++address}` },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw new Error(`sign-in as ${email}: ${res.status} ${await res.text()}`);
  return res.headers.getSetCookie().map((c) => {
    const [pair] = c.split(';');
    const i = pair.indexOf('=');
    return { name: pair.slice(0, i), value: pair.slice(i + 1), url: BASE_URL };
  });
}
let address = 0;

export async function seedDemoData() {
  let cookie = '';
  async function call(method, path, body) {
    const res = await fetch(BASE_URL + path, {
      method,
      headers: { cookie, origin: BASE_URL, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return res.status === 204 ? null : res.json();
  }

  cookie = (await signInCookies(ADMIN)).map((c) => `${c.name}=${c.value}`).join('; ');
  const people = [];
  for (const name of [VOLUNTEER.name, 'Ben Bass', 'Cara Keys', 'Dan Drums', 'Bartholomew Featherstonehaugh-Worthington']) {
    const email = name === VOLUNTEER.name ? VOLUNTEER.email : `${name.toLowerCase().replaceAll(' ', '.')}@example.com`;
    people.push(await call('POST', '/api/admin/users', { name, email, password: VOLUNTEER.password }));
  }
  const band = await call('POST', '/api/teams', { name: 'Worship Band' });
  const greeters = await call('POST', '/api/teams', { name: 'Greeters' });
  for (const p of people) await call('POST', `/api/teams/${band.id}/members`, { userId: p.id });
  for (const p of people.slice(0, 3)) await call('POST', `/api/teams/${greeters.id}/members`, { userId: p.id });

  const event = await call('POST', '/api/events', {
    name: 'Sunday Worship',
    location: 'Sanctuary',
    isRecurring: true,
    rrule: 'FREQ=WEEKLY;BYDAY=SU',
    dtstart: `${day(0)}T00:00:00.000Z`,
    defaultStartTime: '10:00',
    tags: ['Choir sings'],
    roleTemplates: [
      { teamId: greeters.id, name: 'Greeter', slotsCount: 2 },
      { teamId: band.id, name: 'Singers', slotsCount: 2 },
    ],
  });
  await call('POST', '/api/events', {
    name: 'Rummage Sale',
    isRecurring: false,
    occurrenceDate: day(10),
    defaultStartTime: '09:00',
    roleTemplates: [{ teamId: greeters.id, name: 'Cashier', slotsCount: 2 }],
  });

  const range = `from=${day(0)}T00:00:00.000Z&to=${day(60)}T00:00:00.000Z`;
  const dates = (await call('GET', `/api/occurrences?${range}`)).filter((o) => o.eventId === event.id);
  for (const o of dates.slice(0, 3)) {
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(o.startAt));
    for (const p of people.slice(0, 4)) {
      await call('PUT', `/api/availability/${p.id}/dates/${date}`, { status: 'available' });
    }
  }
  await call('POST', `/api/occurrences/${dates[0].id}/auto-schedule`, {});
  return { eventId: event.id, occurrenceId: dates[0].id };
}
