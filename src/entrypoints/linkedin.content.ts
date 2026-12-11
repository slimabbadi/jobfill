import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { createLinkedInHighlights, LINKEDIN_JOB_ATTRIBUTES } from '@/content/linkedin-highlights';
import { createLinkedInMatcher, isLinkedInJobsPage, LINKEDIN_HOST } from '@/lib/linkedin-match';
import { getApplications } from '@/lib/store';
import { getSyncStatus, serverJobLink } from '@/lib/sync-status';
import type { TrackedJob } from '@/lib/linkedin-match';
import { TOOLS, watchToolEnabled } from '@/lib/tools';
import '@/content/linkedin-highlights.css';

function startHighlighting() {
  const highlights = createLinkedInHighlights(document);
  let match: ReturnType<typeof createLinkedInMatcher> | undefined;
  let jobLink: ((job: TrackedJob) => string | undefined) | undefined;
  let revision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let page: URL | undefined;
  let observingJobs = false;

  function scan() {
    clearTimeout(timer);
    timer = undefined;
    if (page && match) highlights.render(page, match, jobLink);
    observer.takeRecords();
  }

  function scheduleScan() {
    timer ??= setTimeout(scan, 100);
  }

  const observer = new MutationObserver(scheduleScan);

  function reloadJobs() {
    const request = ++revision;
    void Promise.all([getApplications(), getSyncStatus()]).then(([jobs, sync]) => {
      if (revision !== request) return;
      match = createLinkedInMatcher(jobs);
      // With sync on, each badge links to the job's page in the web app, where its emails are.
      jobLink = (job) => serverJobLink(sync, job.id);
      scheduleScan();
    }, () => {
      if (revision !== request) return;
      match = undefined;
      highlights.clear();
    });
  }

  const onStorageChange: Parameters<typeof browser.storage.onChanged.addListener>[0] = (changes, area) => {
    if (area === 'local' && (changes.applications || changes.syncState)) reloadJobs();
  };

  function stopObservingJobs() {
    if (!observingJobs) return;
    observingJobs = false;
    ++revision;
    match = undefined;
    observer.disconnect();
    clearTimeout(timer);
    timer = undefined;
    browser.storage.onChanged.removeListener(onStorageChange);
    highlights.clear();
  }

  function updateRoute() {
    if (page?.href === location.href) return;
    page = new URL(location.href);
    if (!isLinkedInJobsPage(page)) {
      stopObservingJobs();
      return;
    }

    if (observingJobs) {
      scan();
      return;
    }
    observingJobs = true;
    browser.storage.onChanged.addListener(onStorageChange);
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
      attributeFilter: LINKEDIN_JOB_ATTRIBUTES,
    });
    reloadJobs();
  }

  const navigation = window.navigation;
  navigation?.addEventListener('currententrychange', updateRoute);
  const routeTimer = navigation ? undefined : setInterval(updateRoute, 500);
  updateRoute();

  return () => {
    navigation?.removeEventListener('currententrychange', updateRoute);
    clearInterval(routeTimer);
    stopObservingJobs();
  };
}

export function mountLinkedInHighlighter() {
  let stop: (() => void) | undefined;
  const unwatch = watchToolEnabled(TOOLS.linkedinHighlighter, (enabled) => {
    if (enabled) {
      stop ??= startHighlighting();
    } else {
      stop?.();
      stop = undefined;
    }
  });
  return () => {
    unwatch();
    stop?.();
  };
}

export default defineContentScript({
  matches: [`*://*.${LINKEDIN_HOST}/*`],
  runAt: 'document_idle',
  main(ctx) {
    ctx.onInvalidated(mountLinkedInHighlighter());
  },
});
