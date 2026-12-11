'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/** Refreshes the page when new email is filed, without a reload. */
export function LiveRefresh() {
  const router = useRouter();
  useEffect(() => {
    // EventSource reconnects by itself after a dropped connection.
    const events = new EventSource('/api/events');
    events.onmessage = () => router.refresh();
    return () => events.close();
  }, [router]);
  return null;
}
