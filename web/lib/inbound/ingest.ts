import { guessCompany, guessRole } from '../guess';
import { findMeaning, mentionsJob } from '../keywords';
import { parseInbound } from './parse';

const TEXT_CHARS = 4000; // Same limit as Gmail sync.

export async function classifyInbound(
  raw: Parameters<typeof parseInbound>[0],
  now: Date,
  options: Parameters<typeof parseInbound>[2],
) {
  const parsed = await parseInbound(raw, now, options);
  if (parsed.kind !== 'mail') return parsed;

  const mail = { ...parsed.mail, text: parsed.mail.text.slice(0, TEXT_CHARS) };
  const meaning = findMeaning(`${mail.subject}\n${mail.text}`);
  const aboutAJob = !!meaning || mentionsJob(mail);
  const company = aboutAJob ? guessCompany(mail) : '';
  const role = aboutAJob ? guessRole(mail, company) : '';
  return {
    kind: 'mail' as const,
    mail: { ...mail, company, role },
    meaning,
    mentionsJob: aboutAJob,
  };
}
