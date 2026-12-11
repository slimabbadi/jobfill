import { norm } from '@shared/text';

/**
 * Phrases that give away what an email means, in German and English. Upper case, umlauts and
 * punctuation don't matter. A * stands for up to 8 words in between.
 *
 * Checked from top to bottom, and the first hit wins. Rejections come first because they
 * also thank you for applying and mention interviews. Leave out words like "leider" or
 * "unfortunately" on their own: receipts use them too.
 */
export const KEYWORDS = {
  rejected: [
    // German
    'für andere * entschieden',
    'für einen anderen * entschieden',
    'für eine andere * entschieden',
    'anderen Kandidaten den Vorzug',
    'anderen Bewerbern den Vorzug',
    'nicht berücksichtigen',
    'nicht in die engere Auswahl',
    'nicht in die nähere Auswahl',
    'nicht weiter berücksichtigt',
    'Bewerbung nicht weiter',
    'Bewerbungsprozess nicht fortsetzen',
    'nicht weiterverfolgen',
    'leider * absagen',
    'leider * Absage',
    'leider keine Zusage',
    'leider keine positive',
    'leider * nicht anbieten',
    'leider gegen',
    'bereits besetzt',
    'anderweitig besetzt',
    'für deine weitere Suche',
    'für Ihre weitere Suche',
    'weiteren Jobsuche',
    'weiteren Bewerbungsweg',
    'weiteren beruflichen Weg',
    // English
    'not be moving forward',
    'not moving forward',
    'not move forward',
    'not to move forward',
    'won’t be moving forward',
    'forward with other',
    'forward with another',
    'proceed with other',
    'proceeding with other',
    'not to proceed',
    'not be proceeding',
    'not proceed with your',
    'not be progressing',
    'pursue other candidates',
    'pursuing other candidates',
    'other candidates whose',
    'position has been filled',
    'role has been filled',
    'no longer considering',
    'not been selected',
    'not selected',
    'not been successful',
    'not successful',
    'was unsuccessful',
    'been unsuccessful',
    'unable to offer you',
    'not able to offer you',
    'regret to inform',
    'unfortunately * other candidates',
    'luck * job search',
    'luck * your search',
    'success * job search',
    'success * your search',
  ],
  offer: [
    // German
    'Vertragsangebot',
    'Arbeitsvertrag',
    'Stelle anbieten',
    'Position anbieten',
    'Job anbieten',
    'Zusage',
    // English
    'pleased to offer you',
    'happy to offer you',
    'excited to offer you',
    'delighted to offer you',
    'like to offer you the',
    'like to offer you a position',
    'extend an offer',
    'extend you an offer',
    'offer letter',
    'employment contract',
  ],
  interview: [
    // German
    'laden dich * ein',
    'laden Sie * ein',
    'dich * einladen',
    'Sie * einladen',
    'Einladung zum',
    'Einladung zu einem',
    'Vorstellungsgespräch',
    'Bewerbungsgespräch',
    'Kennenlerngespräch',
    'Erstgespräch',
    'Telefoninterview',
    'Videointerview',
    'persönlich kennenlernen',
    'näher kennenlernen',
    'besser kennenlernen',
    'Terminvorschläge',
    'Termin vereinbaren',
    'Probearbeiten',
    'Probetag',
    // English
    // Not "invite you" alone: receipts end with "we invite you to learn more about us".
    'invite you * interview',
    'invite you * call',
    'invite you * conversation',
    'invite you * meeting',
    'invite you * chat',
    'interview invitation',
    'invitation to interview',
    'schedule a call',
    'schedule an interview',
    'schedule a time',
    'schedule your interview',
    'book a time',
    'book a slot',
    'set up a call',
    'set up an interview',
    'hop on a call',
    'love to chat',
    'love to speak',
    'like to speak with you',
    'get to know you',
    'your availability',
    'calendly.com',
    'phone screen',
    'coding challenge',
    'take-home',
    'technical assessment',
  ],
  received: [
    // German
    'Bewerbung erhalten',
    'Bewerbung * eingegangen',
    'Eingang deiner Bewerbung',
    'Eingang Ihrer Bewerbung',
    'Dank für deine Bewerbung',
    'Dank für Ihre Bewerbung',
    'danke für deine Bewerbung',
    // English
    'received your application',
    'application has been received',
    'application was received',
    'thank you for applying',
    'thanks for applying',
    'thank you for your application',
    'thanks for your application',
  ],
} as const;

export type Meaning = keyof typeof KEYWORDS;

const toPattern = (phrase: string) =>
  new RegExp(`(?:^| )${phrase.split('*').map(norm).join('(?: [a-z0-9]+){0,8} ')}(?= |$)`);

const RULES = (Object.keys(KEYWORDS) as Meaning[]).flatMap((meaning) =>
  KEYWORDS[meaning].map((phrase) => ({ meaning, phrase, pattern: toPattern(phrase) })),
);

/** What an email means, and the phrase that says so. Undefined when no phrase is in it. */
export function findMeaning(text: string): { meaning: Meaning; phrase: string } | undefined {
  const words = norm(text);
  return RULES.find((r) => r.pattern.test(words));
}

export const JOB_WORDS =
  'bewerbung bewerbungsprozess bewerbungsunterlagen vorstellungsgespräch kandidat kandidaten application applying ' +
  'applied interview candidate candidates candidacy hiring recruiting recruiter';
const JOB_WORD_LIST = JOB_WORDS.split(' ').map(norm);

/** Whether an email is about applying for jobs, judged on this machine. */
export function mentionsJob(email: { subject: string; text: string }): boolean {
  const words = ` ${norm(`${email.subject} ${email.text}`)} `;
  return JOB_WORD_LIST.some((word) => words.includes(` ${word} `)) || !!findMeaning(`${email.subject}\n${email.text}`);
}
