import { useEffect, useId, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { DATE_FIELDS, DATE_PRESETS, DEFAULT_VIEW, FLAGS, SORTS, hasFilters } from '../lib/list-view';
import type { ListView } from '../lib/list-view';
import { STATUS_LABEL } from '../lib/types';
import type { Status } from '../lib/types';
import { isTyping } from './useSelection';
import { Icon } from './icons';
import { statusColor } from './status';

export type UpdateView = (patch: Partial<ListView>) => void;

type DateField = keyof typeof DATE_FIELDS;

interface Props {
  label: string;
  placeholder: string;
  view: ListView;
  update: UpdateView;
  count: number;
  total: number;
  busy?: boolean;
  noun: string;
  sorts: readonly (keyof typeof SORTS)[];
  defaultSort?: string;
  dates: readonly [DateField, ...DateField[]];
  statuses?: readonly Status[];
  sources?: string[];
  companies?: string[];
  tags?: string[];
  flags?: readonly (keyof typeof FLAGS)[];
  children?: ReactNode;
}

export function ListControls({
  label, placeholder, view, update, count, total, noun, sorts, defaultSort = 'Default order',
  dates, statuses, sources, companies, tags, flags, children, busy = false,
}: Props) {
  const filterPanelId = useId();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<{ text: string; base: string }>();
  if (draft && draft.base !== view.query) setDraft(undefined);
  const change = useRef(update);
  change.current = update;
  const query = draft?.base === view.query ? draft.text : view.query;

  useEffect(() => {
    if (busy || query === view.query) return;
    const timeout = setTimeout(() => {
      change.current({ query });
      setDraft(undefined);
    }, 180);
    return () => clearTimeout(timeout);
  }, [busy, query, view.query]);

  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) return;
      const section = event.target instanceof Element ? event.target.closest('section') : null;
      const visible = (el: HTMLElement) => el.getClientRects().length > 0;
      const firstInSection = Array.from(section?.querySelectorAll<HTMLInputElement>('[data-list-search]') ?? []).find(visible);
      const firstOnPage = Array.from(document.querySelectorAll<HTMLInputElement>('[data-list-search]')).find(visible);
      if (input.current && (firstInSection ?? firstOnPage) === input.current) {
        event.preventDefault();
        input.current.focus();
      }
    };
    document.addEventListener('keydown', focusSearch);
    return () => document.removeEventListener('keydown', focusSearch);
  }, []);

  const dateField = view.dateField || dates[0];
  const active = hasFilters(view);
  const countNoun = (active ? total : count) === 1 ? (noun === 'replies' ? 'reply' : noun.replace(/s$/, '')) : noun;
  const chip = (text: string, patch: Partial<ListView>) => (
    <button key={text} className="btn quiet list-chip" type="button" disabled={busy} aria-label={`Remove ${text}`} onClick={() => update(patch)}>
      {text} <span aria-hidden="true">×</span>
    </button>
  );

  return (
    <div className="list-tools">
      <div className="list-toolbar">
        <div className="list-search">
          <Icon name="search" />
          <input ref={input} data-list-search type="search" aria-label={label} aria-keyshortcuts="/" placeholder={placeholder}
            value={query} onChange={(e) => setDraft({ text: e.target.value, base: view.query })}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (!busy) { update({ query }); setDraft(undefined); } } }} />
          {query && (
            <button type="button" className="btn quiet" disabled={busy} aria-label={`Clear query for ${label.replace(/^Search /, '')}`} onClick={() => {
              setDraft(undefined);
              update({ query: '' });
              input.current?.focus();
            }}>×</button>
          )}
        </div>
        <button className="btn" type="button" aria-expanded={filtersOpen} aria-controls={filterPanelId} onClick={() => setFiltersOpen(!filtersOpen)}>Filters</button>
        <select className="list-sort" disabled={busy} aria-label={`Sort ${noun}`} value={view.sort}
          onChange={(e) => update({ sort: sorts.find((sort) => sort === e.target.value) ?? '' })}>
          <option value="">{defaultSort}</option>
          {sorts.map((key) => <option value={key} key={key}>{SORTS[key]}</option>)}
        </select>
        <span className="list-count" role="status">{active ? `${count} of ${total}` : count} {countNoun}</span>
        {children}
      </div>
      {filtersOpen && (
        <fieldset className="list-filter-panel" id={filterPanelId} disabled={busy} aria-label="Filters">
          {statuses && <fieldset>
            <legend>Status</legend>
            <div className="list-checks">{statuses.map((status) => (
              <label key={status}>
                <input type="checkbox" checked={view.statuses.includes(status)} onChange={(e) => update({
                  statuses: e.target.checked ? [...view.statuses, status] : view.statuses.filter((s) => s !== status),
                })} />
                <span className="list-status" style={{ '--s': statusColor(status) } as CSSProperties}>{STATUS_LABEL[status]}</span>
              </label>
            ))}</div>
          </fieldset>}
          <div className="list-fields">
            {sources && <label className="field">
              <span>Source</span>
              <select value={view.source} onChange={(e) => update({ source: e.target.value })}>
                <option value="">All sources</option>
                {view.source && !sources.includes(view.source) && <option>{view.source}</option>}
                {sources.map((source) => <option key={source}>{source}</option>)}
              </select>
            </label>}
            {companies && <label className="field">
              <span>Company</span>
              <select value={view.company} onChange={(e) => update({ company: e.target.value })}>
                <option value="">All companies</option>
                {view.company && !companies.includes(view.company) && <option>{view.company}</option>}
                {companies.map((company) => <option key={company}>{company}</option>)}
              </select>
            </label>}
            {tags && <label className="field">
              <span>Tag</span>
              <select value={view.tag} onChange={(e) => update({ tag: e.target.value })}>
                <option value="">All tags</option>
                {view.tag && !tags.includes(view.tag) && <option>{view.tag}</option>}
                {tags.map((tag) => <option key={tag}>{tag}</option>)}
              </select>
            </label>}
            {dates.length > 1 && <label className="field">
              <span>Date field</span>
              <select value={dateField} onChange={(e) => update({ dateField: dates.find((key) => key === e.target.value) ?? '' })}>
                {dates.map((key) => <option value={key} key={key}>{DATE_FIELDS[key]}</option>)}
              </select>
            </label>}
            <label className="field">
              <span>{dates.length > 1 ? 'Date range' : DATE_FIELDS[dateField]}</span>
              <select value={view.date?.preset ?? ''} onChange={(e) => {
                const value = e.target.value;
                if (value === 'custom') update({ date: { preset: value, from: '', to: '' } });
                else if (value === '7d' || value === '30d' || value === 'month' || value === 'quiet') update({ date: { preset: value } });
                else update({ date: null });
              }}>
                <option value="">Any date</option>
                {Object.entries(DATE_PRESETS).map(([key, name]) => <option value={key} key={key}>{name}</option>)}
              </select>
            </label>
            {view.date?.preset === 'custom' && (
              <>
                <label className="field"><span>From</span><input type="date" value={view.date.from} max={view.date.to || undefined}
                  onChange={(e) => { if (view.date?.preset === 'custom') update({ date: { ...view.date, from: e.target.value } }); }} /></label>
                <label className="field"><span>To</span><input type="date" value={view.date.to} min={view.date.from || undefined}
                  onChange={(e) => { if (view.date?.preset === 'custom') update({ date: { ...view.date, to: e.target.value } }); }} /></label>
              </>
            )}
          </div>
          {flags && <fieldset>
            <legend>Flags</legend>
            <div className="list-checks">{flags.map((flag) => (
              <label key={flag}>
                <input type="checkbox" checked={view.flags.includes(flag)} onChange={(e) => update({
                  flags: e.target.checked ? [...view.flags, flag] : view.flags.filter((f) => f !== flag),
                })} />
                {FLAGS[flag]}
              </label>
            ))}</div>
          </fieldset>}
        </fieldset>
      )}
      {(active || view.sort) && (
        <div className="list-chips" aria-label="Active filters">
          {view.query && chip(`Search: ${view.query}`, { query: '' })}
          {view.statuses.map((status) => chip(STATUS_LABEL[status], { statuses: view.statuses.filter((s) => s !== status) }))}
          {view.source && chip(view.source, { source: '' })}
          {view.company && chip(`Company: ${view.company}`, { company: '' })}
          {view.tag && chip(`Tag: ${view.tag}`, { tag: '' })}
          {view.date && chip(`${DATE_FIELDS[dateField]}: ${view.date.preset === 'custom'
            ? `${view.date.from || 'Any start'} to ${view.date.to || 'any end'}` : DATE_PRESETS[view.date.preset]}`, { date: null })}
          {view.flags.map((flag) => chip(FLAGS[flag], { flags: view.flags.filter((f) => f !== flag) }))}
          {view.sort && chip(`Sort: ${SORTS[view.sort]}`, { sort: '' })}
          <button type="button" className="btn quiet" disabled={busy} onClick={() => { setDraft(undefined); update(DEFAULT_VIEW); }}>Clear all</button>
        </div>
      )}
      {active && count === 0 && (
        <p className="list-empty">No {noun} match.{' '}
          {view.date
            ? <button className="btn quiet" type="button" disabled={busy} onClick={() => update({ date: null })}>Clear the date filter</button>
            : <button className="btn quiet" type="button" disabled={busy} onClick={() => { setDraft(undefined); update(DEFAULT_VIEW); }}>Clear filters</button>}
        </p>
      )}
    </div>
  );
}

export function listOptions(values: (string | undefined)[]): string[] {
  return [...new Set(values.map((value) => value?.trim() ?? '').filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

export function Highlight({ text, query }: { text: string; query: string }) {
  const needle = query.trim();
  const start = needle ? text.toLowerCase().indexOf(needle.toLowerCase()) : -1;
  if (start < 0) return text;
  const end = start + needle.length;
  return <>{text.slice(0, start)}<mark className="list-match">{text.slice(start, end)}</mark>{text.slice(end)}</>;
}
