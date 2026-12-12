import { describe, expect, it } from 'vitest';
import { buildEventIcs, escapeText, eventSequence, foldLine, icsDateTime, icsFileName } from '@/lib/ics';
import { addDays, dayTimeIn, timedEnd, zonedMoment } from '@/lib/zone';

const octets = (line: string) => new TextEncoder().encode(line).length;
const lines = (file: string) => file.split('\r\n');
/** Undoes RFC 5545 folding so a value can be compared as one line. */
const unfold = (file: string) => file.replace(/\r\n /g, '');

describe('an interview as an .ics file', () => {
  it('writes a normal event in UTC, with escaped text, a sequence and CRLF line breaks', () => {
    // 14:30 in Berlin is 13:30 UTC in December and 12:30 UTC in July.
    const start = zonedMoment('2026-12-15', '14:30', 'Europe/Berlin')!;
    const end = zonedMoment('2026-12-15', '15:30', 'Europe/Berlin')!;
    const file = buildEventIcs({
      uid: 'jobfill-interview-1',
      title: 'Interview: Senior Engineer (m/w/d) — Berlin',
      timing: { kind: 'timed', start, end },
      location: 'Acme GmbH, Mitte; 3rd floor',
      description: 'Ask about the team, on-call; and the roadmap.\nBring notes, questions and references.',
      stamp: new Date('2026-12-12T10:00:00Z'),
      sequence: 2,
    });

    expect(file.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n')).toBe(true);
    expect(file.endsWith('END:VCALENDAR\r\n')).toBe(true);
    // Every break is CRLF; the format has no bare newline.
    expect(file.replace(/\r\n/g, '')).not.toContain('\n');

    const flat = unfold(file);
    expect(flat).toContain('BEGIN:VEVENT\r\n');
    expect(flat).toContain('UID:jobfill-interview-1\r\n');
    expect(flat).toContain('DTSTAMP:20261212T100000Z\r\n');
    expect(flat).toContain('SEQUENCE:2\r\n');
    expect(flat).toContain('DTSTART:20261215T133000Z\r\n');
    expect(flat).toContain('DTEND:20261215T143000Z\r\n');
    expect(flat).toContain('SUMMARY:Interview: Senior Engineer (m/w/d) — Berlin\r\n');
    expect(flat).toContain('LOCATION:Acme GmbH\\, Mitte\\; 3rd floor\r\n');
    expect(flat).toContain('DESCRIPTION:Ask about the team\\, on-call\\; and the roadmap.\\nBring notes\\, questions and references.\r\n');
    expect(flat).toContain('END:VEVENT\r\nEND:VCALENDAR\r\n');
  });

  it('leaves optional fields out instead of writing empty properties', () => {
    const start = zonedMoment('2026-12-15', '09:00', 'Europe/Berlin')!;
    const file = buildEventIcs({
      uid: 'jobfill-interview-2',
      title: 'Interview',
      timing: { kind: 'timed', start, end: new Date(start.getTime() + 3_600_000) },
      stamp: new Date('2026-12-12T10:00:00Z'),
    });

    const flat = unfold(file);
    expect(flat).toContain('DTSTART:20261215T080000Z\r\n');
    expect(flat).toContain('SUMMARY:Interview\r\n');
    // The revision is always written, even at its first value.
    expect(flat).toContain('SEQUENCE:0\r\n');
    expect(flat).not.toContain('LOCATION');
    expect(flat).not.toContain('DESCRIPTION');
    expect(lines(file)).not.toContain('LOCATION:');
    expect(lines(file)).not.toContain('DESCRIPTION:');
  });

  it('writes an all-day interview as dates, ending the next day', () => {
    const file = buildEventIcs({
      uid: 'jobfill-interview-3',
      title: 'Interview day',
      timing: { kind: 'all-day', day: '2026-12-15' },
      stamp: new Date('2026-12-12T10:00:00Z'),
    });

    const flat = unfold(file);
    expect(flat).toContain('DTSTART;VALUE=DATE:20261215\r\n');
    // DTEND is exclusive: a one-day event ends the next day.
    expect(flat).toContain('DTEND;VALUE=DATE:20261216\r\n');
    expect(flat).not.toContain('T000000Z');
    expect(addDays('2026-12-15', 1)).toBe('2026-12-16');
  });

  it('folds long lines at 75 octets without cutting a German character in half', () => {
    const title = 'Interview für die Stelle als Senior-Entwicklerin bei der Acme Gesellschaft für Gebäudetechnik — Gespräch mit dem Team und der Geschäftsführung';
    const file = buildEventIcs({
      uid: 'jobfill-interview-4',
      title,
      timing: { kind: 'timed', start: new Date('2026-12-15T13:30:00Z'), end: new Date('2026-12-15T14:30:00Z') },
      stamp: new Date('2026-12-12T10:00:00Z'),
    });

    for (const line of lines(file)) expect(octets(line)).toBeLessThanOrEqual(75);
    expect(lines(file).filter((line) => line.startsWith(' ')).length).toBeGreaterThan(0);
    expect(unfold(file)).toContain(`SUMMARY:${title}\r\n`);
    // Unfolding gives back every character, with no replacement marks.
    expect(unfold(file)).not.toContain('\uFFFD');
  });
});

describe('the calendar format’s escaping and time zones', () => {
  it('escapes backslashes, separators and line breaks, and drops control characters', () => {
    expect(escapeText('a\\b; c, d\ne\r\nf')).toBe('a\\\\b\\; c\\, d\\ne\\nf');
    // NUL and the rest would break or hide the value; a tab is legal in TEXT.
    expect(escapeText('one\u0000two\u0007\tthree')).toBe('onetwo\tthree');
  });

  it('folds a line at 75 octets and marks continuations with one space', () => {
    const folded = foldLine(`SUMMARY:${'ö'.repeat(40)}`);
    const parts = folded.split('\r\n');
    expect(octets(parts[0])).toBeLessThanOrEqual(75);
    expect(parts.every((part) => octets(part) <= 75)).toBe(true);
    expect(parts.slice(1).every((part) => part.startsWith(' '))).toBe(true);
    expect(folded.replace(/\r\n /g, '')).toBe(`SUMMARY:${'ö'.repeat(40)}`);
  });

  it('writes the moment in UTC for the owner’s zone', () => {
    expect(icsDateTime(new Date('2026-12-15T13:30:00.000Z'))).toBe('20261215T133000Z');
    // Berlin is one hour ahead in winter and two in summer.
    expect(zonedMoment('2026-12-15', '14:30', 'Europe/Berlin')!.toISOString()).toBe('2026-12-15T13:30:00.000Z');
    expect(zonedMoment('2026-07-15', '14:30', 'Europe/Berlin')!.toISOString()).toBe('2026-07-15T12:30:00.000Z');
    expect(dayTimeIn(zonedMoment('2026-07-15', '14:30', 'Europe/Berlin')!, 'Europe/Berlin')).toEqual({
      day: '2026-07-15',
      time: '14:30',
    });
  });

  it('rolls an end at or before the start into the next morning', () => {
    const evening = timedEnd('2026-12-15', '23:30', '00:30', 'Europe/Berlin')!;
    expect(evening.start.toISOString()).toBe('2026-12-15T22:30:00.000Z');
    // 00:30 on 16 December in Berlin is 23:30 UTC on the 15th.
    expect(evening.end.toISOString()).toBe('2026-12-15T23:30:00.000Z');
    expect(evening.end.getTime() - evening.start.getTime()).toBe(3_600_000);

    const midday = timedEnd('2026-12-15', '14:30', '15:30', 'Europe/Berlin')!;
    expect(midday.end.toISOString()).toBe('2026-12-15T14:30:00.000Z');
  });

  it('refuses an end equal to the start instead of making a day-long event', () => {
    expect(timedEnd('2026-12-15', '14:30', '14:30', 'Europe/Berlin')).toBeNull();
  });

  it('refuses an end inside the skipped daylight-saving hour instead of rolling it a day', () => {
    // Berlin jumps from 02:00 to 03:00 on 28 March 2027, so 02:30 does not exist that day.
    expect(timedEnd('2027-03-28', '01:30', '02:30', 'Europe/Berlin')).toBeNull();
  });

  it('refuses an hour the clock skips and a time that is not a time', () => {
    // Berlin jumps from 02:00 to 03:00 on 29 March 2026.
    expect(zonedMoment('2026-03-29', '02:30', 'Europe/Berlin')).toBeNull();
    expect(zonedMoment('2026-12-15', '25:00', 'Europe/Berlin')).toBeNull();
    expect(zonedMoment('2026-02-30', '09:00', 'Europe/Berlin')).toBeNull();
    expect(timedEnd('2026-03-29', '02:30', '03:30', 'Europe/Berlin')).toBeNull();
  });

  it('derives the calendar revision from the row, so it only goes up across reloads', () => {
    const createdAt = Date.parse('2026-12-01T09:00:00Z');
    expect(eventSequence(createdAt, createdAt)).toBe(0);
    const first = eventSequence(createdAt, createdAt + 60_000);
    expect(first).toBe(60);
    expect(eventSequence(createdAt, createdAt + 120_000)).toBeGreaterThan(first);
    // A row whose clock went backwards never carries a negative revision.
    expect(eventSequence(createdAt, createdAt - 60_000)).toBe(0);

    const file = buildEventIcs({
      uid: 'jobfill-interview-5',
      title: 'Interview',
      timing: { kind: 'all-day', day: '2026-12-15' },
      stamp: new Date('2026-12-12T10:00:00Z'),
      sequence: eventSequence(createdAt, createdAt + 120_000),
    });
    expect(file).toContain('SEQUENCE:120\r\n');
  });

  it('names the downloaded file by its day, with nothing about the company in it', () => {
    expect(icsFileName('2026-12-15')).toBe('jobfill-interview-2026-12-15.ics');
  });
});
