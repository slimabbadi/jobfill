'use client';

import { useEffect } from 'react';

/**
 * Tells the server the owner opened this job, so a reply that arrived before now stops being
 * marked new. Runs after mount rather than during render: a prefetched page must not clear it.
 * A keepalive request survives leaving the page straight away, and nothing here changes a job's
 * status or marks mail as read.
 */
export function MarkViewed({ jobId }: { jobId: string }) {
  useEffect(() => {
    fetch(`/api/jobs/${encodeURIComponent(jobId)}/viewed`, { method: 'POST', keepalive: true })
      .catch((error) => console.error('Could not note the job as viewed', error));
  }, [jobId]);
  return null;
}
