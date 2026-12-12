/**
 * One interview as an `.ics` file, written in the browser so the schedule never leaves the web app.
 * RFC 5545 needs CRLF line breaks, escaped text and lines of at most 75 octets; times are written
 * as UTC instants, so the file means the same event in every calendar app.
 */

/** YYYYMMDDTHHMMSSZ: the form RFC 5545 wants for a moment in UTC. */
export function icsDateTime(at: Date): string {
  return at.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/** Backslashes, semicolons, commas and line breaks are the characters the format reserves. */
export function escapeText(text: string): string {
  return text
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

export interface IcsEvent {
  /** Stable for this interview, so importing the same file twice updates rather than duplicates. */
  uid: string;
  title: string;
  start: Date;
  end?: Date;
  location?: string;
  description?: string;
  /** When the file was made, as DTSTAMP. */
  stamp: Date;
}

/** A complete calendar holding one event. Empty optional fields are left out, not sent blank. */
export function buildEventIcs(event: IcsEvent): string {
  const line = (name: string, value: string) => foldLine(`${name}:${value}`);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Jobfill//Jobfill//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    line('UID', escapeText(event.uid)),
    line('DTSTAMP', icsDateTime(event.stamp)),
    line('DTSTART', icsDateTime(event.start)),
    ...(event.end ? [line('DTEND', icsDateTime(event.end))] : []),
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
