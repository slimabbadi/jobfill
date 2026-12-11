'use client';

import { useState } from 'react';

/** Opens or closes every email in a job's history, which are folded one by one. */
export function ExpandEmails({ target }: { target: string }) {
  const [open, setOpen] = useState(false);
  return (
    <button
      type="button"
      className="btn quiet"
      aria-controls={target}
      onClick={() => {
        const emails = [...(document.getElementById(target)?.querySelectorAll('details') ?? [])];
        const next = emails.some((email) => !email.open);
        for (const email of emails) email.open = next;
        setOpen(next);
      }}
    >
      {open ? 'Close all emails' : 'Open all emails'}
    </button>
  );
}
