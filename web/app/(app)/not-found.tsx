import type { Metadata } from 'next';
import { NotFoundCard } from '@/components/not-found-card';

export const metadata: Metadata = { title: 'Page not found' };

// Inside the app shell, whose `main` already wraps this.
export default function NotFound() {
  return (
    <div className="centered">
      <NotFoundCard />
    </div>
  );
}
