import assert from 'node:assert/strict';
import test from 'node:test';
import { dayKey } from '../src/monthGrid.ts';
import {
  familyIcsUrl,
  occurrencesInRange,
  parseFamilyCalendar,
  zonedWallTimeToUtc,
} from '../src/familyIcs.ts';
import { DEFAULT_GOOGLE_CALENDAR_EMBED_URL } from '../src/calendarDetect.ts';

const december = { start: new Date(2026, 11, 1), end: new Date(2027, 0, 1) };

test('public ics url comes from the family embed src', () => {
  assert.equal(
    familyIcsUrl(DEFAULT_GOOGLE_CALENDAR_EMBED_URL),
    'https://calendar.google.com/calendar/ical/mikewilley%40gmail.com/public/basic.ics',
  );
  assert.equal(familyIcsUrl('https://example.com/calendar'), null);
});

test('folded lines and escaped commas become one event title', () => {
  const ics = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'UID:one@example.com',
    'DTSTART;VALUE=DATE:20261225',
    'DTEND;VALUE=DATE:20261226',
    'SUMMARY:Federal holiday: Christmas\\, Day',
    '  and evening',
    'LOCATION:Home',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const [event] = occurrencesInRange(parseFamilyCalendar(ics), december);
  assert.equal(event.title, 'Federal holiday: Christmas, Day and evening');
  assert.equal(event.location, 'Home');
  assert.equal(event.allDay, true);
  assert.equal(dayKey(new Date(event.start)), '2026-12-25');
  assert.equal(dayKey(new Date(event.end)), '2026-12-26');
});

test('all-day weekly repeats land in December and honor EXDATE', () => {
  const ics = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'UID:katie@example.com',
    'DTSTART;VALUE=DATE:20260330',
    'DTEND;VALUE=DATE:20260406',
    'RRULE:FREQ=WEEKLY;INTERVAL=2',
    'EXDATE;VALUE=DATE:20261207',
    'SUMMARY:Katie in Norfolk',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:bea@example.com',
    'DTSTART;VALUE=DATE:20250821',
    'DTEND;VALUE=DATE:20250825',
    'RRULE:FREQ=WEEKLY;WKST=SU;INTERVAL=2;BYDAY=TH',
    'EXDATE;VALUE=DATE:20261126',
    'SUMMARY:Bea and Mary',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\n');
  const events = occurrencesInRange(parseFamilyCalendar(ics), december);
  const katie = events.filter(event => event.title === 'Katie in Norfolk').map(event => dayKey(new Date(event.start)));
  const bea = events.filter(event => event.title === 'Bea and Mary').map(event => dayKey(new Date(event.start)));
  assert.deepEqual(katie, ['2026-12-21']);
  assert.deepEqual(bea, ['2026-12-10', '2026-12-24']);
  const skipped = events.find(event => dayKey(new Date(event.start)) === '2026-12-07');
  assert.equal(skipped, undefined);
});

test('a weekly series stops at UNTIL', () => {
  const ics = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'UID:done@example.com',
    'DTSTART;TZID=America/New_York:20261103T170000',
    'DTEND;TZID=America/New_York:20261103T180000',
    'RRULE:FREQ=WEEKLY;UNTIL=20261117T220000Z;BYDAY=TU',
    'SUMMARY:Ended in November',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\n');
  const events = occurrencesInRange(parseFamilyCalendar(ics), december);
  assert.deepEqual(events, []);
});

test('Eastern wall times become the right UTC instant in winter and summer', () => {
  assert.equal(zonedWallTimeToUtc(2026, 11, 20, 16, 30, 0, 'America/New_York').toISOString(), '2026-12-20T21:30:00.000Z');
  assert.equal(zonedWallTimeToUtc(2026, 6, 20, 16, 30, 0, 'America/New_York').toISOString(), '2026-07-20T20:30:00.000Z');
  const ics = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'UID:troop@example.com',
    'DTSTART;TZID=America/New_York:20261220T163000',
    'DTEND;TZID=America/New_York:20261220T180000',
    'SUMMARY:Troop 21',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\n');
  const [event] = occurrencesInRange(parseFamilyCalendar(ics), december);
  assert.equal(event.start, '2026-12-20T21:30:00.000Z');
  assert.equal(event.end, '2026-12-20T23:00:00.000Z');
  assert.equal(event.allDay, false);
});

test('a feed that is not a calendar is rejected', () => {
  assert.throws(() => parseFamilyCalendar('<html>denied</html>'), /not a calendar/);
});
