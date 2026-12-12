/**
 * Starter templates for saved answers, in the two languages the owner applies in. They are
 * suggestions: the dashboard loads one into the editor, and the owner rewrites the placeholders
 * before saving. Nothing here is saved or filled on its own.
 */
export interface AnswerStarter {
  id: string;
  language: 'en' | 'de';
  question: string;
  answer: string;
}

export const ANSWER_STARTERS: AnswerStarter[] = [
  {
    id: 'en-why-company',
    language: 'en',
    question: 'Why do you want to work here?',
    answer: 'I want to work at [company] because [what draws you to their product, team or mission], and [how your experience helps].',
  },
  {
    id: 'en-heard-about-us',
    language: 'en',
    question: 'How did you hear about us?',
    answer: 'I found this role through [job board, LinkedIn, a colleague or a newsletter].',
  },
  {
    id: 'en-salary',
    language: 'en',
    question: 'What are your salary expectations?',
    answer: 'I’m looking for [amount] gross per year, depending on the responsibilities and benefits.',
  },
  {
    id: 'en-start-date',
    language: 'en',
    question: 'When can you start?',
    answer: 'I can start on [date], after a notice period of [period].',
  },
  {
    id: 'de-warum-unternehmen',
    language: 'de',
    question: 'Warum möchten Sie bei uns arbeiten?',
    answer: 'Ich möchte bei [Unternehmen] arbeiten, weil [was Sie an Produkt, Team oder Aufgabe überzeugt] und [wie Ihre Erfahrung dazu passt].',
  },
  {
    id: 'de-aufmerksam',
    language: 'de',
    question: 'Wie sind Sie auf uns aufmerksam geworden?',
    answer: 'Ich habe die Stelle über [Jobbörse, LinkedIn, eine Kollegin oder einen Newsletter] gefunden.',
  },
  {
    id: 'de-gehalt',
    language: 'de',
    question: 'Wie hoch sind Ihre Gehaltsvorstellungen?',
    answer: 'Ich strebe [Betrag] Euro brutto pro Jahr an, abhängig von Aufgaben und Benefits.',
  },
  {
    id: 'de-eintritt',
    language: 'de',
    question: 'Wann können Sie anfangen?',
    answer: 'Ich kann zum [Datum] anfangen, nach einer Kündigungsfrist von [Zeitraum].',
  },
];

export const startersFor = (language: AnswerStarter['language']) =>
  ANSWER_STARTERS.filter((starter) => starter.language === language);
