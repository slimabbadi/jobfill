'use client';

import { createContext, useCallback, useContext, useEffect, useState } from 'react';

/** A failure passes `{ failed: true }` and stays up until it's dismissed. */
type Show = (text: string, undo?: () => void, options?: { failed?: boolean }) => void;

const NoticeContext = createContext<Show>(() => undefined);

/** Says what just happened, with an Undo when there is one. Reaches every page, so one toast is ever up. */
export const useNotice = () => useContext(NoticeContext);

const SHOWN_FOR = 10_000;

export function NoticeProvider({ children }: { children: React.ReactNode }) {
  const [notice, setNotice] = useState<{ text: string; undo?: () => void; failed?: boolean } | null>(null);
  const show = useCallback<Show>((text, undo, options) => setNotice({ text, undo, failed: options?.failed }), []);

  useEffect(() => {
    // A failure stays until it's dismissed, so it can't vanish before it's read.
    if (!notice || notice.failed) return;
    const timer = setTimeout(() => setNotice(null), SHOWN_FOR);
    return () => clearTimeout(timer);
  }, [notice]);

  return (
    <NoticeContext value={show}>
      {children}
      <div role="status" className="toast-area">
        {notice && (
          <div className="toast">
            {notice.text}
            {notice.undo && (
              <button
                type="button"
                onClick={() => {
                  setNotice(null);
                  notice.undo?.();
                }}
              >
                Undo
              </button>
            )}
            {notice.failed && (
              <button type="button" onClick={() => setNotice(null)}>
                Dismiss
              </button>
            )}
          </div>
        )}
      </div>
    </NoticeContext>
  );
}
