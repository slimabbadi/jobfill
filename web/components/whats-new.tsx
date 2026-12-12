'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, MouseEvent } from 'react';
import type { Status } from '@shared/types';
import { STATUS_LABEL } from '@shared/types';
import { SUGGESTED } from '@/components/review-email';
import { READS_AS } from '@/lib/email-kinds';
import type { EmailKind } from '@/lib/db/schema';
import { SEEN_KEY, SHOWN_KEY, eventKey, readKeys, step, summary, writeKeys } from '@/lib/whats-new';
import styles from './whats-new.module.css';

export interface NewReply {
  id: string;
  /** The job it is for, or its subject when no job is known. */
  label: string;
  kind: EmailKind;
  when: string;
}

export interface NewFound {
  key: string;
  ids: string[];
  label: string;
  status: Status;
  when: string;
}

/** Rows a group lists before it says how many more there are. */
const ROWS = 3;

// readKeys and writeKeys catch the throw to tell blocked storage from empty storage, so they take the area itself.
// eslint-disable-next-line jobfill/no-direct-storage -- see above; safe-storage can't report "blocked" apart from "empty"
const local = () => localStorage;
// eslint-disable-next-line jobfill/no-direct-storage -- see above
const session = () => sessionStorage;

/** Opens a folded section even when its link is the one already in the address bar. */
function openSection(event: MouseEvent<HTMLAnchorElement>) {
  if (location.hash === event.currentTarget.hash) window.dispatchEvent(new HashChangeEvent('hashchange'));
}

/**
 * New since the last visit: replies and found applications that arrived while Today was closed, or
 * while it was open. Shows them once, with a short reveal, and only when the owner can see them. What
 * counts as seen lives in this browser; nothing here writes to the server or changes any review.
 */
export function WhatsNew({ replies, found }: { replies: NewReply[]; found: NewFound[] }) {
  const items = useMemo(() => ({
    replies: replies.map((r) => ({ ...r, keys: [eventKey(r.id)] })),
    found: found.map((f) => ({ ...f, keys: f.ids.map(eventKey) })),
  }), [replies, found]);
  const current = useMemo(() => [...items.replies, ...items.found].flatMap((i) => i.keys), [items]);
  const signature = current.join(' ');

  const [view, setView] = useState({ shown: [] as string[], revealed: [] as string[], reveals: 0, synced: false });
  const latest = useRef(current);
  latest.current = current;
  const inView = useRef(typeof IntersectionObserver === 'undefined');

  const sync = useCallback(() => {
    const seen = readKeys(local, SEEN_KEY);
    // Without storage every visit would look like the first, so nothing is ever new.
    if (seen === undefined) return;
    const next = step(latest.current, seen, readKeys(session, SHOWN_KEY) ?? [], document.visibilityState === 'visible' && inView.current);
    if (next.seen && !writeKeys(local, SEEN_KEY, next.seen)) return;
    writeKeys(session, SHOWN_KEY, next.shown);
    setView((was) => {
      if (next.revealed.length) return { shown: next.shown, revealed: next.revealed, reveals: was.reveals + 1, synced: true };
      return was.synced && next.shown.join(' ') === was.shown.join(' ') ? was : { ...was, shown: next.shown, synced: true };
    });
  }, []);

  // Watches whichever element holds the section's place: the panel, or a marker while it is empty.
  const observer = useRef<IntersectionObserver | null>(null);
  const place = useRef<Element | null>(null);
  const watch = useCallback((el: Element | null) => {
    if (place.current) observer.current?.unobserve(place.current);
    place.current = el;
    if (el) observer.current?.observe(el);
  }, []);
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => {
      const entry = entries.findLast((e) => e.target === place.current);
      if (!entry) return;
      inView.current = entry.isIntersecting;
      if (entry.isIntersecting) sync();
    });
    observer.current = io;
    if (place.current) io.observe(place.current);
    return () => {
      io.disconnect();
      observer.current = null;
    };
  }, [sync]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') sync();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [sync]);

  // New props come from a reload, or from the live refresh when the worker files new mail.
  useEffect(sync, [signature, sync]);

  const dismiss = () => {
    writeKeys(session, SHOWN_KEY, []);
    setView((was) => ({ ...was, shown: [], revealed: [] }));
  };

  const shown = new Set(view.shown);
  const revealed = new Set(view.revealed);
  const newReplies = items.replies.filter((r) => r.keys.some((k) => shown.has(k)));
  const newFound = items.found.filter((f) => f.keys.some((k) => shown.has(k)));
  if (!newReplies.length && !newFound.length) return <span ref={watch} className={styles.marker} data-whats-new-empty={view.synced || undefined} aria-hidden />;

  // The panel itself rises in only when it opens on this reveal; later arrivals rise in as rows.
  const opening = view.revealed.length > 0 && view.shown.every((k) => revealed.has(k));
  let order = 0;
  const enter = (keys: string[]) => {
    if (!keys.some((k) => revealed.has(k))) return {};
    return { 'data-enter': true, style: { '--i': order++ } as CSSProperties };
  };

  return (
    <section ref={watch} className={styles.panel} aria-labelledby="whats-new-h" data-enter={opening || undefined} data-whats-new>
      <div className={styles.head}>
        <div className={styles.title}>
          <span key={view.reveals} className={styles.signal} data-ping={view.revealed.length > 0 || undefined} aria-hidden />
          <h3 id="whats-new-h">New since your last visit</h3>
        </div>
        <button type="button" className={`btn quiet ${styles.dismiss}`} onClick={dismiss}>Dismiss</button>
      </div>
      <p className={styles.summary} role="status">{summary(newReplies.length, newFound.length)}</p>
      <div className={styles.groups}>
        {newReplies.length > 0 && (
          <Group title="Replies to check" href="#replies" link="Review replies" total={newReplies.length}>
            {newReplies.slice(0, ROWS).map((r) => (
              <li key={r.id} className={styles.row} {...enter(r.keys)}>
                <span className={`status s-${SUGGESTED[r.kind] ?? 'saved'} ${styles.what}`}><span>{r.label}</span></span>
                <span className={styles.meta}>{READS_AS[r.kind]}</span>
                <span className={styles.when}>{r.when}</span>
              </li>
            ))}
          </Group>
        )}
        {newFound.length > 0 && (
          <Group title="Found in your email" href="#found" link="Review found applications" total={newFound.length}>
            {newFound.slice(0, ROWS).map((f) => (
              <li key={f.key} className={styles.row} {...enter(f.keys)}>
                <span className={`status s-${f.status} ${styles.what}`}><span>{f.label}</span></span>
                <span className={styles.meta}>{STATUS_LABEL[f.status]}</span>
                <span className={styles.when}>{f.when}</span>
              </li>
            ))}
          </Group>
        )}
      </div>
    </section>
  );
}

function Group({ title, href, link, total, children }: {
  title: string;
  href: string;
  link: string;
  total: number;
  children: React.ReactNode;
}) {
  const more = total - ROWS;
  return (
    <div className={styles.group}>
      <h4 className={styles.groupTitle}>{title} <span className="count">{total}</span></h4>
      <ul className={styles.rows}>
        {children}
        {more > 0 && <li className={styles.more}>and {more} more</li>}
      </ul>
      <a className={styles.link} href={href} onClick={openSection}>{link}</a>
    </div>
  );
}
