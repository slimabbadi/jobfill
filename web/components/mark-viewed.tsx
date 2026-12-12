'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/**
 * Tells the server the owner opened this job, so a reply found before now stops being marked new.
 * Runs after mount rather than during render: a prefetched page must not clear it. A keepalive
 * request survives leaving the page straight away, and the router refresh drops the cached copy
 * of Today and the board so Back shows them without the old marker. Nothing here changes a job's
 * status or marks mail as read.
 */
export function MarkViewed({ jobId, hasNew }: { jobId: string; hasNew: boolean }) {
  const router = useRouter();
  useEffect(() => {
    // A quiet job has nothing to clear, so opening it writes nothing and refreshes nothing.
    if (!hasNew) return;
    let live = true;
    const mark = async () => {
      try {
        const response = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/viewed`, { method: 'POST', keepalive: true });
        if (!response.ok) console.error('Could not note the job as viewed:', response.status);
        else if (live) router.refresh();
      } catch (error) {
        console.error('Could not note the job as viewed', error);
      }
    };
    void mark();
    return () => {
      live = false;
    };
  }, [hasNew, jobId, router]);
  return null;
}
