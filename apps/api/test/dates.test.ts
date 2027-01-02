import { expect, it } from 'vitest';
import { mergeTags, toAppDateKey } from '@lhcc/shared';
import { combineDateAndTimeInZone, formatInAppTimezone } from '../src/lib/dates.js';

it('files an evening event under the church’s date, not the UTC date', () => {
  expect(toAppDateKey('2030-07-05T01:00:00Z')).toBe('2030-07-04');
  expect(toAppDateKey('2030-07-05T04:00:00Z')).toBe('2030-07-05');
});

it('converts church wall-clock time with daylight saving', () => {
  expect(combineDateAndTimeInZone('2030-07-07', '10:00', 'America/New_York').toISOString()).toBe('2030-07-07T14:00:00.000Z');
  expect(combineDateAndTimeInZone('2030-12-08', '10:00', 'America/New_York').toISOString()).toBe('2030-12-08T15:00:00.000Z');
  expect(formatInAppTimezone(new Date('2030-12-08T15:00:00Z'), 'h:mm a')).toBe('10:00 AM');
});

it('merges event and date tags without repeats', () => {
  expect(mergeTags(['Choir sings'], ['Choir sings', 'Potluck'])).toEqual(['Choir sings', 'Potluck']);
});
