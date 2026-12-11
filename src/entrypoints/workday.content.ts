import { defineContentScript } from 'wxt/utils/define-content-script';
import { startFiller } from '@/content/filler';
import { useFlow } from '@/lib/fill';
import { workdayFlow } from '@/lib/workday-flow';
import { WORKDAY_MATCHES } from '@/lib/workday-hosts';

// The form filler plus Workday's wizard steps and custom widgets, only on Workday hosts.
export default defineContentScript({
  matches: WORKDAY_MATCHES,
  allFrames: true,
  runAt: 'document_idle',
  main(ctx) {
    useFlow(workdayFlow);
    startFiller(ctx, workdayFlow);
  },
});
