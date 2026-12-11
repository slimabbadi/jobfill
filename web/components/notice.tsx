'use client';

import { createContext, useCallback, useContext, useEffect, useState } from 'react';

type Show = (text: string, undo?: () => void) => void;

const NoticeContext = createContext<Show>(() => undefined);

/** Says what just happened, with an Undo when there is one. Reaches every page, so one toast is ever up. */
export const useNotice = () => useContext(NoticeContext);

const SHOWN_FOR = 10_000;

export function NoticeProvider({ children }: { children: React.ReactNode }) {
  const [notice, setNotice] = useState<{ text: string; undo?: () => void } | null>(null);
  const show = useCallback<Show>((text, undo) => setNotice({ text, undo }), []);

  useEffect(() => {
    if (!notice) return;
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
          </div>
        )}
      </div>
    </NoticeContext>
  );
}
