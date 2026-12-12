import { describe, expect, it } from 'vitest';
import { buildEventIcs, escapeText, foldLine, icsDateTime, icsFileName } from '@/lib/ics';
import { dayTimeIn, zonedMoment } from '@/lib/zone';

const octets = (line: string) => new TextEncoder().encode(line).length;
const lines = (file: string) => file.split('\r\n');
/** Undoes RFC 5545 folding so a value can be compared as one line. */
const unfold = (file: string) => file.replace(/\r\n /g, '');

describe('an interview as an .ics file', () => {
  it('writes a normal event in UTC, with escaped text and CRLF line breaks', () => {
    // 14:30 in Berlin is 13:30 UTC in December and 12:30 UTC in July.
    const start = zonedMoment('2026-12-15', '14:30', 'Europe/Berlin')!;
    const end = zonedMoment('2026-12-15', '15:30', 'Europe/Berlin')!;
    const file = buildEventIcs({
      uid: 'jobfill-interview-1',
      title: 'Interview: Senior Engineer (m/w/d) — Berlin',
      start,
      end,
      location: 'Acme GmbH, Mitte; 3rd floor',
      description: 'Ask about the team, on-call; and the roadmap.\nBring notes, questions and references.',
      stamp: new Date('2026-12-12T10:00:00Z'),
    });

    expect(file.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n')).toBe(true);
    expect(file.endsWith('END:VCALENDAR\r\n')).toBe(true);
    // Every break is CRLF; the format has no bare newline.
    expect(file.replace(/\r\n/g, '')).not.toContain('\n');

    const flat = unfold(file);
    expect(flat).toContain('BEGIN:VEVENT\r\n');
    expect(flat).toContain('UID:jobfill-interview-1\r\n');
    expect(flat).toContain('DTSTAMP:20261212T100000Z\r\n');
    expect(flat).toContain('DTSTART:20261215T133000Z\r\n');
    expect(flat).toContain('DTEND:20261215T143000Z\r\n');
    expect(flat).toContain('SUMMARY:Interview: Senior Engineer (m/w/d) — Berlin\r\n');
    expect(flat).toContain('LOCATION:Acme GmbH\\, Mitte\\; 3rd floor\r\n');
    expect(flat).toContain('DESCRIPTION:Ask about the team\\, on-call\\; and the roadmap.\\nBring notes\\, questions and references.\r\n');
    expect(flat).toContain('END:VEVENT\r\nEND:VCALENDAR\r\n');
  });

  it('leaves optional fields out instead of writing empty properties', () => {
    const start = zonedMoment('2026-12-15', '09:00', 'Europe/Berlin')!;
    const file = buildEventIcs({ uid: 'jobfill-interview-2', title: 'Interview', start, stamp: new Date('2026-12-12T10:00:00Z') });

    const flat = unfold(file);
    expect(flat).toContain('DTSTART:20261215T080000Z\r\n');
    expect(flat).toContain('SUMMARY:Interview\r\n');
    expect(flat).not.toContain('DTEND');
    expect(flat).not.toContain('LOCATION');
    expect(flat).not.toContain('DESCRIPTION');
    expect(lines(file)).not.toContain('LOCATION:');
    expect(lines(file)).not.toContain('DESCRIPTION:');
  });

  it('folds long lines at 75 octets without cutting a German character in half', () => {
    const title = 'Interview für die Stelle als Senior-Entwicklerin bei der Acme Gesellschaft für Gebäudetechnik — Gespräch mit dem Team und der Geschäftsführung';
    const file = buildEventIcs({
      uid: 'jobfill-interview-3',
      title,
      start: new Date('2026-12-15T13:30:00Z'),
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
  it('escapes backslashes, separators and line breaks', () => {
    expect(escapeText('a\\b; c, d\ne\r\nf')).toBe('a\\\\b\\; c\\, d\\ne\\nf');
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

  it('refuses an hour the clock skips and a time that is not a time', () => {
    // Berlin jumps from 02:00 to 03:00 on 29 March 2026.
    expect(zonedMoment('2026-03-29', '02:30', 'Europe/Berlin')).toBeNull();
    expect(zonedMoment('2026-12-15', '25:00', 'Europe/Berlin')).toBeNull();
    expect(zonedMoment('2026-02-30', '09:00', 'Europe/Berlin')).toBeNull();
  });

  it('names the downloaded file by its day, with nothing about the company in it', () => {
    expect(icsFileName('2026-12-15')).toBe('jobfill-interview-2026-12-15.ics');
  });
});
