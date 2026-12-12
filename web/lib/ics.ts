/**
 * One interview as an `.ics` file, written in the browser so the schedule never leaves the web app.
 * RFC 5545 needs CRLF line breaks, escaped text and lines of at most 75 octets; timed events are
 * written as UTC instants, so the file means the same event in every calendar app.
 */
import { addDays } from './zone';
import { stripUnprintable } from './unprintable';

/** YYYYMMDDTHHMMSSZ: the form RFC 5545 wants for a moment in UTC. */
export function icsDateTime(at: Date): string {
  return at.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/** YYYYMMDD: the form an all-day event's DTSTART and DTEND use. */
export function icsDate(day: string): string {
  return day.replace(/-/g, '');
}

/**
 * RFC 5545's revision, as whole seconds since the interview was saved. It comes from the row, so a
 * download from a fresh page still carries a higher number than an earlier one and calendars
 * replace the event instead of keeping the old copy. A row that was never edited is 0.
 */
export function eventSequence(createdAt: number, updatedAt: number): number {
  return Math.max(0, Math.floor((updatedAt - createdAt) / 1000));
}

/**
 * Backslashes, semicolons, commas and line breaks are the characters the format reserves. Control
 * characters would render as nothing or break a calendar's parser, so they are removed; a tab is
 * legal in TEXT and is kept.
 */
export function escapeText(text: string): string {
  return stripUnprintable(text)
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n?/g, '\n')
    .replace(/\n/g, '\\n');
}

const encoder = new TextEncoder();

/**
 * Splits a line at 75 octets, counting UTF-8 bytes so a German character is never cut in half. A
 * continuation line begins with one space, so it carries 74 octets of content.
 */
export function foldLine(line: string): string {
  const pieces: string[] = [];
  let piece = '';
  let bytes = 0;
  for (const character of line) {
    const size = encoder.encode(character).length;
    const room = pieces.length ? 74 : 75;
    if (bytes + size > room) {
      pieces.push(piece);
      piece = character;
      bytes = size;
    } else {
      piece += character;
      bytes += size;
    }
  }
  pieces.push(piece);
  return pieces.join('\r\n ');
}

/** When the event happens: an instant pair, or a whole calendar day. */
export type IcsTiming =
  | { kind: 'timed'; start: Date; end: Date }
  | { kind: 'all-day'; day: string };

export interface IcsEvent {
  /** Stable for this interview, so importing the same file twice updates rather than duplicates. */
  uid: string;
  title: string;
  timing: IcsTiming;
  location?: string;
  description?: string;
  /** When the file was made, as DTSTAMP. */
  stamp: Date;
  /** Revision, raised when the owner edits an event they already downloaded. */
  sequence?: number;
}

/** A complete calendar holding one event. Empty optional fields are left out, not sent blank. */
export function buildEventIcs(event: IcsEvent): string {
  const line = (name: string, value: string) => foldLine(`${name}:${value}`);
  const timing = event.timing.kind === 'all-day'
    ? [
        `DTSTART;VALUE=DATE:${icsDate(event.timing.day)}`,
        // DTEND is exclusive, so a one-day event ends the next day.
        `DTEND;VALUE=DATE:${icsDate(addDays(event.timing.day, 1))}`,
      ]
    : [
        line('DTSTART', icsDateTime(event.timing.start)),
        line('DTEND', icsDateTime(event.timing.end)),
      ];
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Jobfill//Jobfill//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    line('UID', escapeText(event.uid)),
    line('DTSTAMP', icsDateTime(event.stamp)),
    line('SEQUENCE', String(event.sequence ?? 0)),
    ...timing,
    line('SUMMARY', escapeText(event.title)),
    ...(event.location?.trim() ? [line('LOCATION', escapeText(event.location))] : []),
    ...(event.description?.trim() ? [line('DESCRIPTION', escapeText(event.description))] : []),
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return `${lines.join('\r\n')}\r\n`;
}

/** A file name that survives every file system: company and role are not in it at all. */
export function icsFileName(day: string): string {
  return `jobfill-interview-${day}.ics`;
}
