import { linkedInJobId, postingNameKey } from '@/lib/linkedin-match';
import type { createLinkedInMatcher, TrackedJob } from '@/lib/linkedin-match';
import { cleanLabel } from '@/lib/text';

// LinkedIn's authenticated and public layouts differ. Prefer posting IDs and links.
// Class names identify the card or header and its text when stable attributes aren't present.
// The 2026 search-results layout hashes its class names; its cards carry the ID in componentkey.
const IDS = ['data-job-id', 'data-occludable-job-id', 'data-entity-urn', 'componentkey'];
const NEW_CARD = '[role="button"][componentkey^="job-card-component-ref-"]';
const ID_ELEMENT = `[data-job-id], [data-occludable-job-id], [data-entity-urn^="urn:li:jobPosting:"], ${NEW_CARD}`;
const SELECTORS = {
  card: `${ID_ELEMENT}, [data-view-name="job-card"], .job-card-container, .job-search-card`,
  jobLink: 'a[href*="/jobs/view/"], a[href*="currentJobId="]',
  cardTitle: '.job-card-list__title, .job-card-container__link, .base-search-card__title, .artdeco-entity-lockup__title a',
  cardCompany: '.artdeco-entity-lockup__subtitle, .job-card-container__company-name, .job-card-container__primary-description, .base-search-card__subtitle',
  cardBody: '.artdeco-entity-lockup__content, .base-search-card__info',
  detail: '[data-view-name="job-details-top-card"], .job-details-jobs-unified-top-card__container--two-pane, .job-details-jobs-unified-top-card__container, .jobs-unified-top-card, .jobs-details-top-card, .top-card-layout',
  detailTitle: 'h1 a, h1, .job-details-jobs-unified-top-card__job-title, .jobs-unified-top-card__job-title',
  detailCompany: '.job-details-jobs-unified-top-card__company-name, .jobs-unified-top-card__company-name, .jobs-details-top-card__company-url',
  companyLink: 'a[href*="/company/"]',
} as const;
export const LINKEDIN_JOB_ATTRIBUTES = [...IDS, 'href', 'aria-label', 'data-view-name'];

const MARK = 'data-jobfill-linkedin-status';
// The new layout's header block has no padding of its own, so the color bar needs room.
const PAD = 'data-jobfill-linkedin-pad';
const BADGE = 'data-jobfill-linkedin-badge';
const DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });

function readId(element: Element): string | undefined {
  for (const attr of IDS) {
    const value = element.getAttribute(attr);
    const id = value?.match(/^(?:urn:li:jobPosting:|job-card-component-ref-)?(\d+)$/)?.[1];
    if (id) return id;
  }
  return undefined;
}

/**
 * LinkedIn repeats card text for screen readers and prefixes it with words like "Selected". The
 * aria-hidden copy is the text on screen, so prefer it over the whole element.
 */
function visibleText(element: Element | null | undefined): string {
  const hidden = element?.querySelector('[aria-hidden="true"]')?.textContent;
  return cleanLabel(hidden?.trim() ? hidden : element?.textContent ?? '');
}

function readPosting(root: Element, page: URL, detail = false) {
  const link = root.querySelector(SELECTORS.jobLink);
  const href = link?.getAttribute('href');
  const postingUrl = href ? URL.parse(href, page) : null;
  // Cards with hashed classes have no title or company elements to go by: the title is the first
  // paragraph, the company the second.
  const [firstLine, secondLine] = detail ? [] : Array.from(root.querySelectorAll('p'));
  const title = root.querySelector(detail ? SELECTORS.detailTitle : SELECTORS.cardTitle) ?? link ?? firstLine;
  const company = detail
    ? root.querySelector(SELECTORS.detailCompany)
      ?? Array.from(root.querySelectorAll(SELECTORS.companyLink)).find((link) => link.textContent?.trim())
    : root.querySelector(SELECTORS.cardCompany) ?? secondLine;
  const identifiedChild = root.querySelector(ID_ELEMENT);
  return {
    id: readId(root)
      ?? (postingUrl ? linkedInJobId(postingUrl.href) : undefined)
      ?? (identifiedChild ? readId(identifiedChild) : undefined),
    title: cleanLabel(title?.getAttribute('aria-label') ?? title?.querySelector('[aria-hidden="true"]')?.textContent ?? title?.textContent ?? ''),
    company: visibleText(company),
  };
}

/** In the new layout the header is the smallest block holding the posting link and the company link. */
function findNewDetail(doc: Document): Element | null {
  const link = Array.from(doc.querySelectorAll('a[href*="/jobs/view/"]')).find((link) => !link.closest(`${SELECTORS.card}, li`));
  for (let block = link?.parentElement; block && block !== doc.body; block = block.parentElement) {
    if (block.querySelector(`${SELECTORS.card}, li`)) return null;
    if (block.querySelector(SELECTORS.companyLink)) return block;
  }
  return null;
}

/** The text column of a card. The new layout's card is a row, so the badge goes next to the title's paragraphs. */
function cardSlot(card: Element): Element {
  const body = card.querySelector(SELECTORS.cardBody);
  if (body || !card.matches(NEW_CARD)) return body ?? card;
  const [title, company] = card.querySelectorAll('p');
  let column = title?.parentElement;
  while (column && company && !column.contains(company)) column = column.parentElement;
  return column ?? card;
}

function findCards(doc: Document, detail: Element | null): Set<Element> {
  const cards = new Set<Element>();
  const exclude = `${SELECTORS.detail}, a, button`;
  for (const node of doc.querySelectorAll(SELECTORS.card)) {
    if (node.closest(exclude) || node.parentElement?.closest(SELECTORS.card) || (detail && node.contains(detail))) continue;
    cards.add(node);
  }
  for (const link of doc.querySelectorAll(SELECTORS.jobLink)) {
    if (link.parentElement?.closest(SELECTORS.card) || link.closest(SELECTORS.detail)) continue;
    const item = link.closest('li, article');
    if (item && !(detail && item.contains(detail))) cards.add(item);
  }
  return cards;
}

function badgeFor(match: ReturnType<ReturnType<typeof createLinkedInMatcher>>) {
  if (!match) return undefined;
  const { job, confidence } = match;
  const rejected = job.status === 'rejected';
  const status = rejected ? 'rejected' : 'applied';
  if (confidence === 'name') return { status: `possible-${status}`, text: `Possibly ${status}` };
  if (confidence === 'company') return { status: `company-${status}`, text: `${rejected ? 'Rejected' : 'Applied'} here before` };

  const label = rejected ? 'Rejected' : 'Applied';
  const at = rejected
    ? job.history.findLast((event) => event.status === 'rejected')?.at
    : job.appliedAt ?? job.history.findLast((event) => event.status === 'applied')?.at;
  const date = at === undefined ? undefined : new Date(at);
  return { status, text: date && Number.isFinite(date.getTime()) ? `${label} · ${DATE.format(date)}` : label };
}

/** A link to the job in Jobfill. LinkedIn's card is a button, so the click must not reach it. */
function openLink(doc: Document, href: string) {
  const link = doc.createElement('a');
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = 'Open in Jobfill';
  for (const type of ['click', 'keydown']) link.addEventListener(type, (event) => event.stopPropagation());
  return link;
}

export function createLinkedInHighlights(doc: Document) {
  const marks = new Map<Element, HTMLSpanElement>();
  const shown = new WeakMap<HTMLSpanElement, string>();

  function remove(target: Element, label: HTMLSpanElement) {
    label.remove();
    target.removeAttribute(MARK);
    target.removeAttribute(PAD);
    marks.delete(target);
  }

  return {
    /** `jobLink` returns the job's page in Jobfill, when there is one to open. */
    render(page: URL, match: ReturnType<typeof createLinkedInMatcher>, jobLink?: (job: TrackedJob) => string | undefined) {
      const marked = new Set<Element>();
      const classicDetail = doc.querySelector(SELECTORS.detail);
      const detail = classicDetail ?? findNewDetail(doc);
      const selectedId = linkedInJobId(page.href);
      let selectedCardName: string | undefined;

      function apply(target: Element, slot: Element, posting: ReturnType<typeof readPosting>) {
        const found = match(posting);
        const badge = badgeFor(found);
        if (!found || !badge) return;
        const href = jobLink?.(found.job);
        const label = marks.get(target) ?? doc.createElement('span');
        if (!marks.has(target)) {
          label.setAttribute(BADGE, '');
          marks.set(target, label);
        }
        if (target.getAttribute(MARK) !== badge.status) target.setAttribute(MARK, badge.status);
        const content = `${badge.text}\0${href ?? ''}`;
        if (shown.get(label) !== content) {
          label.replaceChildren(badge.text, ...(href ? [' · ', openLink(doc, href)] : []));
          shown.set(label, content);
        }
        if (label.parentElement !== slot) slot.append(label);
        marked.add(target);
      }

      for (const card of findCards(doc, detail)) {
        const posting = readPosting(card, page);
        if (selectedId && posting.id === selectedId) selectedCardName = postingNameKey(posting);
        apply(card, cardSlot(card), posting);
      }

      if (detail) {
        const posting = readPosting(detail, page, true);
        if (!posting.id || !selectedId || posting.id === selectedId) {
          // A split view can still show the previous job after the URL changes.
          const routeIdentifiesHeader = page.pathname.startsWith('/jobs/view/')
            || (selectedCardName && selectedCardName === postingNameKey(posting));
          apply(detail, detail, { ...posting, id: posting.id ?? (routeIdentifiesHeader ? selectedId : undefined) });
          if (!classicDetail && marked.has(detail) && !detail.hasAttribute(PAD)) detail.setAttribute(PAD, '');
        }
      }

      for (const [target, label] of marks) {
        if (!marked.has(target)) remove(target, label);
      }
    },
    clear() {
      for (const [target, label] of marks) remove(target, label);
    },
  };
}
