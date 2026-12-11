/**
 * Guesses which company and role an application email is about, from the subject, the text and
 * the sender. Only a suggestion: the owner checks it before a job is added.
 */

interface Mail {
  from: string;
  subject: string;
  text: string;
}

/** Mail services, job boards and applicant tracking systems: their domain says nothing about the employer. */
const NOT_EMPLOYERS = new Set([
  'gmail', 'googlemail', 'outlook', 'hotmail', 'live', 'yahoo', 'icloud', 'gmx', 'web', 't-online', 'posteo', 'proton', 'protonmail',
  'linkedin', 'stepstone', 'xing', 'indeed', 'glassdoor', 'monster', 'instaffo', 'join', 'wellfound', 'otta', 'welcometothejungle',
  'personio', 'greenhouse', 'greenhouse-mail', 'lever', 'ashbyhq', 'myworkday', 'workday', 'smartrecruiters', 'recruitee',
  'softgarden', 'successfactors', 'jobs2web', 'onlyfy', 'teamtailor', 'workable', 'bamboohr', 'jobvite', 'icims', 'rexx-systems',
  'dvinci', 'concludis', 'umantis', 'taleo', 'avature', 'pinpointhq', 'homerun', 'breezy', 'jazzhr', 'substack', 'mailchimp',
  'sendgrid', 'mailgun', 'amazonses', 'hubspot',
]);

/** Words a sender name adds around the company: "Acme Hiring Team", "Careers at Acme". */
const SENDER_NOISE =
  /\b(hiring|recruiting|recruitment|recruiter|talent( acquisition)?|careers?|jobs?|people( team)?|hr|human resources|team|karriere|personalabteilung|bewerbermanagement|notifications?|no-?reply|germany|deutschland)\b/gi;
const LEGAL_FORM = /\b(gmbh|ag|se|kg|kgaa|ug|mbh|inc|ltd|llc|corp|co|b\.?v|s\.?a)\b\.?/i;

const tidy = (name: string) =>
  name
    .replace(/["“”]/g, '')
    .replace(/\s*[(\[].*$/, '')
    .replace(/[\s!.,:;|–-]+$/, '')
    .replace(/^the\s+/i, '')
    .trim();

/** "buying-labs-gmbh" -> "Buying Labs GmbH" */
const fromSlug = (slug: string) =>
  slug
    .split('-')
    .filter(Boolean)
    .map((w) => (LEGAL_FORM.test(w) && w.length <= 5 ? w.replace(/^gmbh$/i, 'GmbH').replace(/^(ag|se|kg|ug)$/i, (m) => m.toUpperCase()) : w[0].toUpperCase() + w.slice(1)))
    .join(' ');

/** Any character that doesn't end a sentence; a dot inside a number ("85.000 €") doesn't. */
const IN_SENTENCE = String.raw`(?:[^.!?\n]|\.(?=\d))`;

/** "AW: Bewerbung …" is a reply to the owner's own mail, and "AW" isn't a company. */
const withoutReplyPrefix = (subject: string) => subject.replace(/^(?:(?:re|aw|wg|fwd?|antw)\s*:\s*)+/i, '');

const PHRASES: RegExp[] = [
  // "Acme | Your application", "Acme: Thank you", "Acme − Bewerbung als …"
  /^([^:|]{2,40}?)\s*(?:[:|]| l | - | − | – )\s*(?:your application|deine bewerbung|ihre bewerbung|thank you|thanks|application|bewerbung)/i,
  /your application was sent to (.+)$/i,
  /deine bewerbung (?:wurde )?an (.+?) (?:gesendet|übermittelt)/i,
  // "applying to the UI/UX Engineer role at Acme", "Your application to Engineer (m/w/d) | Remote at Acme"
  new RegExp(String.raw`\b(?:applying|applied|application)\s+(?:to|for)\s+(?:the\s+)?${IN_SENTENCE}{2,120}?\s+at\s+(.+?)(?:[.!?\n,|/]| - | – |$)`, 'i'),
  /\b(?:applying|applied|application|apply)\b[^.!?\n]{0,40}?\b(?:to|at|with)\s+(.+?)(?:[.!?\n|/]| - | – |$)/i,
  /\b(?:interest in|interest in joining|interesse an)\s+(.+?)(?:[.!?\n,|/]| - |$)/i,
  /\b(?:bewerbung|stelle)\b[^.!?\n]{0,80}?\bbei\s+(.+?)(?:[.!?\n|/]| - | – | als | wurde |$)/i,
];

const ROLE_WORDS = /\b(engineer|developer|entwickler|manager|designer|consultant|position|role|stelle|job|werkstudent|praktikum|intern)\b/i;

/** Company names start with a capital or a digit, and aren't job titles or sentences. */
const looksLikeName = (name: string) =>
  name.length >= 2 && name.length <= 50 && /^[\p{Lu}\d]/u.test(name) && name.split(/\s+/).length <= 5 && !ROLE_WORDS.test(name);

function fromPhrases(mail: Mail): string {
  for (const place of [withoutReplyPrefix(mail.subject), mail.text.slice(0, 1500)]) {
    for (const phrase of PHRASES) {
      const found = phrase.exec(place)?.[1];
      const name = found ? tidy(found) : '';
      if (looksLikeName(name)) return name;
    }
  }
  return '';
}

function fromSender(from: string): string {
  const address = /<([^>]+)>/.exec(from)?.[1] ?? from.trim();
  const shown = from.replace(/<[^>]*>/, '');
  const display = shown.includes('@') ? '' : tidy(shown);
  const [local = '', domain = ''] = address.toLowerCase().split('@');

  // Personio sends from <company>-jobs@...personio.de, often with a recruiter's name shown.
  const slug = /^(.+?)(?:-\d+)?-jobs$/.exec(local)?.[1];
  if (slug && domain.includes('personio')) return fromSlug(slug);

  // A sender name that is clearly a company: "Acme GmbH", "Acme Hiring Team".
  if (display && (LEGAL_FORM.test(display) || new RegExp(SENDER_NOISE.source, 'i').test(display))) {
    const name = tidy(display.replace(/\bvia\b.*$/i, '').replace(/\b(at|bei|from)\b/gi, ' ').replace(SENDER_NOISE, ' ').replace(/\s+/g, ' '));
    if (name.length >= 2) return name;
  }

  // The employer's own domain: jobs@acme.de -> Acme.
  const labels = domain.split('.');
  const label = labels.length >= 2 ? labels[labels.length - 2] : '';
  if (label && !NOT_EMPLOYERS.has(label) && !labels.some((l) => NOT_EMPLOYERS.has(l))) {
    return label[0].toUpperCase() + label.slice(1);
  }
  return '';
}

export function guessCompany(mail: Mail): string {
  return fromPhrases(mail) || fromSender(mail.from);
}

const ROLE: RegExp[] = [
  /\b(?:bewerbung|application)\s+(?:als|as|for(?: the)?)\s+(.+?)(?:\s+(?:bei|at|position|role)\b|[|!.(]| - | – |$)/i,
  /\bfor the (.+?) (?:position|role)\b/i,
  /\bals (.+?) bei\b/i,
  new RegExp(String.raw`\b(?:applying|applied|application)\s+(?:to|for)\s+(?:the\s+)?(${IN_SENTENCE}+?)\s+(?:(?:role|position)\s+)?at\b`, 'i'),
];

export function guessRole(mail: Mail, company = ''): string {
  for (const place of [mail.subject, mail.text.slice(0, 1500)]) {
    for (const pattern of ROLE) {
      const found = pattern.exec(place)?.[1];
      const role = found ? tidy(found) : '';
      if (role.length >= 2 && role.length <= 80 && /^[\p{Lu}\d(]/u.test(role) && role !== company) return role;
    }
  }
  return '';
}
