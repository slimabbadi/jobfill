import type { Metadata, Viewport } from 'next';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import '@shared-ui/tokens.css';
import '@shared-ui/bulk.css';
import './globals.css';
import './bulk.css';
import '@shared-ui/list-tools.css';

export const metadata: Metadata = {
  title: { default: 'Jobfill', template: '%s – Jobfill' },
  description: 'Your job applications and the replies to them.',
  robots: { index: false, follow: false },
};
export const viewport: Viewport = { themeColor: '#08090a', colorScheme: 'dark' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
