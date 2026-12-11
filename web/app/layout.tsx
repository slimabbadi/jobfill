import type { Metadata, Viewport } from 'next';
import '@fontsource-variable/bricolage-grotesque';
import '@fontsource-variable/public-sans';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Jobfill', template: '%s – Jobfill' },
  description: 'Your job applications and the replies to them.',
  robots: { index: false, follow: false },
};
export const viewport: Viewport = { themeColor: '#15213b' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
