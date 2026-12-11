import type { Metadata } from 'next';
import { NotFoundCard } from '@/components/not-found-card';

export const metadata: Metadata = { title: 'Page not found' };

// Standalone, outside the app shell, so this page owns the `main` landmark.
export default function NotFound() {
  return (
    <main className="centered">
      <NotFoundCard />
    </main>
  );
}
