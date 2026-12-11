import type { WaitlistLocale } from '@/lib/waitlist';

export interface Copy {
  meta: { title: string; description: string };
  /** The other language, shown in the header. `name` is written in that language. */
  other: { locale: WaitlistLocale; name: string; label: string };
  home: string;
  hero: { title: string; lede: string };
  form: {
    heading: string;
    email: string;
    placeholder: string;
    consent: string;
    noticeTitle: string;
    notice: string;
    confirmation: string;
    submit: string;
    pending: string;
    honeypot: string;
    errors: { email: string; consent: string; rate: string; failed: string };
    doneTitle: string;
    done: string;
  };
  example: { label: string; source: string; time: string; subject: string; quote: string; suggestion: string; accept: string; ignore: string; caption: string };
  featuresTitle: string;
  features: { title: string; text: string }[];
  portals: string[];
  freeTitle: string;
  free: string[];
  legal: string;
}

// The names the form builders use for themselves, so they are the same in both languages.
const PORTALS = ['Personio', 'softgarden', 'JOIN', 'Recruitee', 'onlyfy', 'd.vinci', 'rexx', 'SuccessFactors'];

export const COPY: Record<WaitlistLocale, Copy> = {
  en: {
    meta: {
      title: 'Jobfill Cloud waitlist',
      description:
        'Jobfill fills in German and English application forms, keeps a board of every application and sorts your Gmail replies onto the right job. Join the waitlist for Jobfill Cloud.',
    },
    other: { locale: 'de', name: 'Deutsch', label: 'Diese Seite auf Deutsch' },
    home: 'Jobfill home',
    hero: {
      title: 'Fill in applications faster and never lose track of one.',
      lede: 'Jobfill fills in application forms in German and English from details you save once. It keeps a board of every application and sorts the replies in your Gmail onto the right job. Jobfill Cloud is the hosted version. Join the waitlist and we’ll tell you when it opens.',
    },
    form: {
      heading: 'Join the waitlist',
      email: 'Email address',
      placeholder: 'you@example.com',
      consent: 'Email me about the Jobfill Cloud launch.',
      noticeTitle: 'What we do with your data',
      notice:
        'We store your email address, the language of this page and the time you signed up. We use them only to send you news about the Jobfill Cloud launch. We don’t share them, show ads or train AI on them. Your consent is the legal basis, and you can withdraw it at any time. To be deleted, just ask: reply to any email from us and we’ll remove your entry.',
      confirmation: 'We’ll email you once to confirm your address before we send anything else.',
      submit: 'Join the waitlist',
      pending: 'Joining…',
      honeypot: 'Leave this empty',
      errors: {
        email: 'Enter a valid email address, like name@example.com.',
        consent: 'Tick the box so we’re allowed to email you about the launch.',
        rate: 'Too many attempts from your network. Try again in a few minutes.',
        failed: 'That didn’t go through. Try again in a minute.',
      },
      doneTitle: 'Thanks, you’re on the waitlist.',
      done: 'Next we’ll email you once to confirm your address. We won’t send anything else before you do.',
    },
    example: {
      label: 'Example',
      source: 'Gmail',
      time: 'Today',
      subject: 'Your application: Frontend Developer',
      quote: '“Thank you for your interest in the role. After careful consideration we have decided to go ahead with other candidates.”',
      suggestion: 'Move Frontend Developer at Example Ltd to Rejected?',
      accept: 'Accept',
      ignore: 'Ignore',
      caption: 'An example of a reply Jobfill finds in Gmail. The job only moves when you accept.',
    },
    featuresTitle: 'What Jobfill does',
    features: [
      {
        title: 'Fills in the form',
        text: 'Save your details, resume and standard answers once. Jobfill enters them into German and English application forms, including those from:',
      },
      {
        title: 'One board for every application',
        text: 'Every job you apply to sits on one board, from saved to offer or rejection. You see what is waiting for you at a glance.',
      },
      {
        title: 'Replies land on the right job',
        text: 'Jobfill reads your Gmail for receipts, interview invitations and rejections, and suggests which job each one belongs to. Nothing changes until you confirm it.',
      },
    ],
    portals: PORTALS,
    freeTitle: 'The extension stays free',
    free: [
      'The browser extension works without an account and keeps your details in your browser. It stays free. You can also run the web app yourself: it is open source under the AGPL and free to self-host.',
      'Jobfill Cloud is the web app hosted for you in the EU, so you don’t have to run a server. Jobfill Cloud will be a paid service.',
    ],
    legal: 'Legal notice: details follow before launch',
  },
  de: {
    meta: {
      title: 'Jobfill Cloud: Warteliste',
      description:
        'Jobfill füllt deutsche und englische Bewerbungsformulare aus, führt ein Board für jede Bewerbung und ordnet Antworten aus Gmail dem richtigen Job zu. Trag dich auf die Warteliste für Jobfill Cloud ein.',
    },
    other: { locale: 'en', name: 'English', label: 'This page in English' },
    home: 'Jobfill Startseite',
    hero: {
      title: 'Bewerbungen schneller ausfüllen und keine aus den Augen verlieren.',
      lede: 'Jobfill füllt Bewerbungsformulare auf Deutsch und Englisch mit Angaben aus, die du einmal speicherst. Du siehst jede Bewerbung auf einem Board, und Antworten aus deinem Gmail landen beim passenden Job. Jobfill Cloud ist die gehostete Version. Trag dich auf die Warteliste ein, dann sagen wir dir Bescheid, sobald sie startet.',
    },
    form: {
      heading: 'Auf die Warteliste',
      email: 'E-Mail-Adresse',
      placeholder: 'du@example.com',
      consent: 'Ich möchte E-Mails zum Start von Jobfill Cloud bekommen.',
      noticeTitle: 'Was wir mit deinen Daten machen',
      notice:
        'Wir speichern deine E-Mail-Adresse, die Sprache dieser Seite und den Zeitpunkt deiner Anmeldung. Wir nutzen sie nur, um dir Neuigkeiten zum Start von Jobfill Cloud zu schicken. Wir geben sie nicht weiter, zeigen keine Werbung und trainieren keine KI damit. Rechtsgrundlage ist deine Einwilligung, die du jederzeit widerrufen kannst. Zum Löschen genügt eine Nachricht: Antworte auf eine beliebige E-Mail von uns, dann entfernen wir deinen Eintrag.',
      confirmation: 'Wir schicken dir einmal eine E-Mail, um deine Adresse zu bestätigen, bevor wir dir etwas anderes senden.',
      submit: 'Auf die Warteliste',
      pending: 'Einen Moment …',
      honeypot: 'Bitte leer lassen',
      errors: {
        email: 'Gib eine gültige E-Mail-Adresse ein, zum Beispiel name@example.com.',
        consent: 'Setz den Haken, damit wir dir E-Mails zum Start schicken dürfen.',
        rate: 'Von deinem Netzwerk kamen zu viele Versuche. Probier es in ein paar Minuten noch einmal.',
        failed: 'Das hat nicht geklappt. Probier es gleich noch einmal.',
      },
      doneTitle: 'Danke, du bist auf der Warteliste.',
      done: 'Als Nächstes schicken wir dir einmal eine E-Mail, um deine Adresse zu bestätigen. Vorher senden wir dir nichts anderes.',
    },
    example: {
      label: 'Beispiel',
      source: 'Gmail',
      time: 'Heute',
      subject: 'Deine Bewerbung: Frontend-Entwickler (m/w/d)',
      quote: '„Vielen Dank für dein Interesse an der Stelle. Nach sorgfältiger Prüfung haben wir uns für andere Bewerbungen entschieden.“',
      suggestion: 'Frontend-Entwickler bei Beispiel GmbH auf „Absage“ setzen?',
      accept: 'Übernehmen',
      ignore: 'Ignorieren',
      caption: 'Ein Beispiel für eine Antwort, die Jobfill in Gmail findet. Der Job wechselt erst, wenn du übernimmst.',
    },
    featuresTitle: 'Was Jobfill macht',
    features: [
      {
        title: 'Füllt das Formular aus',
        text: 'Speichere deine Angaben, deinen Lebenslauf und deine Standardantworten einmal. Jobfill trägt sie in deutsche und englische Bewerbungsformulare ein, auch bei:',
      },
      {
        title: 'Ein Board für jede Bewerbung',
        text: 'Jede Stelle, auf die du dich bewirbst, steht auf einem Board, von „gespeichert“ bis Zusage oder Absage. So siehst du sofort, was auf dich wartet.',
      },
      {
        title: 'Antworten landen beim richtigen Job',
        text: 'Jobfill sucht in deinem Gmail nach Eingangsbestätigungen, Einladungen und Absagen und schlägt vor, zu welchem Job sie gehören. Es ändert sich nichts, bevor du es bestätigst.',
      },
    ],
    portals: PORTALS,
    freeTitle: 'Die Erweiterung bleibt kostenlos',
    free: [
      'Die Browser-Erweiterung funktioniert ohne Konto und behält deine Daten in deinem Browser. Sie bleibt kostenlos. Die Web-App kannst du auch selbst betreiben: Sie ist Open Source unter der AGPL und kostenlos zum Selbst-Hosten.',
      'Jobfill Cloud ist die Web-App, die wir für dich in der EU hosten, damit du keinen Server betreiben musst. Jobfill Cloud wird ein kostenpflichtiger Dienst.',
    ],
    legal: 'Impressum: Angaben folgen vor dem Start',
  },
};

export const isLocale = (value: string): value is WaitlistLocale => value === 'de' || value === 'en';
