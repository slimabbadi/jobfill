import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { isLocale } from './copy';
import './site.css';

// These pages are public: no owner check here, and they read nothing from the database.
// They render per request so SITE_URL, set when the container starts, reaches the hreflang links.
export const dynamic = 'force-dynamic';

// The app's root layout asks search engines to stay away; these pages are meant to be found.
export const metadata: Metadata = { robots: { index: true, follow: true } };

export default async function SiteLayout({ children, params }: LayoutProps<'/[locale]'>) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  // The root layout fixes <html lang="en">, so the page language is set on this wrapper.
  return <div className="site" lang={locale}>{children}</div>;
}
