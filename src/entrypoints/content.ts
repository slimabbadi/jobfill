import { defineContentScript } from 'wxt/utils/define-content-script';
import { startFiller } from '@/content/filler';
import { WORKDAY_MATCHES } from '@/lib/workday-hosts';

// Workday hosts load workday.content.ts instead, which adds the Workday flow to this same filler.
export default defineContentScript({
  matches: ['<all_urls>'],
  excludeMatches: WORKDAY_MATCHES,
  allFrames: true,
  runAt: 'document_idle',
  main: (ctx) => startFiller(ctx),
});
