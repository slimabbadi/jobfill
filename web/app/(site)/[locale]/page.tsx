import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Mark } from '@shared-ui/icons';
import { COPY, isLocale, type Copy } from './copy';
import { WaitlistForm } from './waitlist-form';

/** The public address of these pages, for hreflang. Without it the links are left out rather than guessed. */
function siteUrl(): URL | undefined {
  const value = process.env.SITE_URL?.trim();
  return value ? new URL(value) : undefined;
}

export async function generateMetadata({ params }: PageProps<'/[locale]'>): Promise<Metadata> {
  const { locale } = await params;
  if (!isLocale(locale)) return {};
  const { meta } = COPY[locale];
  const base = siteUrl();
  const at = (path: string) => new URL(path, base).href;
  return {
    title: { absolute: meta.title },
    description: meta.description,
    alternates: base
      ? { canonical: at(`/${locale}`), languages: { de: at('/de'), en: at('/en'), 'x-default': at('/en') } }
      : undefined,
  };
}

function ExampleReply({ copy }: { copy: Copy['example'] }) {
  return (
    <figure className="wl-example">
      <div className="wl-reply">
        <div className="wl-meta">
          <span>{copy.source}</span>
          <span>{copy.time}</span>
          <span className="wl-tag">{copy.label}</span>
        </div>
        <p className="wl-subject">{copy.subject}</p>
        <blockquote>{copy.quote}</blockquote>
        <div className="wl-decision">
          <span className="status s-rejected">{copy.suggestion}</span>
          <span className="wl-actions" aria-hidden="true">
            <span className="btn primary">{copy.accept}</span>
            <span className="btn">{copy.ignore}</span>
          </span>
        </div>
      </div>
      <figcaption>{copy.caption}</figcaption>
    </figure>
  );
}

export default async function Landing({ params }: PageProps<'/[locale]'>) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const copy = COPY[locale];

  return (
    <>
      <header className="wl-bar">
        <div className="wl-wrap">
          <Link href={`/${locale}`} className="wl-brand" aria-label={copy.home}>
            <Mark />
            Jobfill
          </Link>
          <Link href={`/${copy.other.locale}`} className="wl-switch" lang={copy.other.locale} hrefLang={copy.other.locale} aria-label={copy.other.label}>
            {copy.other.name}
          </Link>
        </div>
      </header>

      <main>
        <div className="wl-wrap wl-hero">
          <div className="wl-intro">
            <h1>{copy.hero.title}</h1>
            <p className="wl-lede">{copy.hero.lede}</p>
            <WaitlistForm locale={locale} copy={copy.form} />
          </div>
          <ExampleReply copy={copy.example} />
        </div>

        <section className="wl-wrap wl-section" aria-labelledby="what">
          <h2 id="what">{copy.featuresTitle}</h2>
          <ul className="wl-features">
            {copy.features.map((feature, i) => (
              <li key={feature.title}>
                <h3>{feature.title}</h3>
                <div>
                  <p>{feature.text}</p>
                  {i === 0 && (
                    <ul className="wl-portals">
                      {copy.portals.map((name) => <li key={name}>{name}</li>)}
                    </ul>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section className="wl-wrap wl-section" aria-labelledby="free">
          <h2 id="free">{copy.freeTitle}</h2>
          <div className="wl-prose">
            {copy.free.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
          </div>
        </section>
      </main>

      <footer className="wl-footer">
        <div className="wl-wrap">
          <span>Jobfill</span>
          {/* TODO(owner): replace with a link to the Impressum once the operator's details exist.
              Legally required for German-language sites before public launch. */}
          <span data-todo="impressum">{copy.legal}</span>
        </div>
      </footer>
    </>
  );
}
