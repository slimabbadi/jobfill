/// <reference types="chrome" />
import { workdayFixture } from '../tests/workday-fixture';
import { expect, test } from './fixtures';

test('fills and follows the current Workday step in the built extension', async ({ context, extensionId }) => {
  const worker = context.serviceWorkers().find((w) => new URL(w.url()).host === extensionId)!;
  await worker.evaluate(async () => {
    await chrome.storage.local.set({
      profile: {
        firstName: 'Ada',
        lastName: 'Lovelace',
        country: 'Germany',
        email: 'ada@example.com',
        phone: '+49 151 2345678',
        address1: 'Musterstraße 1',
        city: 'Berlin',
        postalCode: '10115',
        workAuthorized: 'yes',
        needsSponsorship: 'no',
        startDate: '2027-06',
      },
      answers: [{ id: 'source', question: 'How did you hear about us?', answer: 'LinkedIn', updatedAt: 0 }],
    });
  });
  const page = await context.newPage();
  const url = 'https://example.wd1.myworkdayjobs.com/de-DE/careers/job/Engineer_R1/apply/applyManually';
  await page.route(url, (route) => route.fulfill({ contentType: 'text/html', body: workdayFixture('de').page }));
  await page.goto(url);

  // Jobfill uses closed shadow roots. CDP can find their controls without changing the shipped UI.
  const cdp = await context.newCDPSession(page);
  async function jobfillNode(selector: string) {
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    const nodes = (node: typeof root): (typeof root)[] => [node, ...(node.children ?? []).flatMap(nodes)];
    for (const host of nodes(root).filter((node) => node.attributes?.includes('data-jobfill-ui'))) {
      for (const shadow of host.shadowRoots ?? []) {
        const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: shadow.nodeId, selector });
        if (nodeId) return nodeId;
      }
    }
    return 0;
  }
  async function clickJobfill(selector: string) {
    let nodeId = 0;
    await expect.poll(async () => (nodeId = await jobfillNode(selector))).toBeGreaterThan(0);
    const { model: { content: [left, top, , , right, bottom] } } = await cdp.send('DOM.getBoxModel', { nodeId });
    if (left === undefined || top === undefined || right === undefined || bottom === undefined) {
      throw new Error(`Jobfill control has no box: ${selector}`);
    }
    await page.mouse.click((left + right) / 2, (top + bottom) / 2);
  }
  async function panelHtml() {
    const nodeId = await jobfillNode('aside:not([hidden])');
    return nodeId ? (await cdp.send('DOM.getOuterHTML', { nodeId })).outerHTML : '';
  }
  /** The panel's fields for the step on screen; "Last fill" is history from the step before it. */
  async function panelSectionsHtml() {
    return (await panelHtml()).replace(/<section class="last-fill"[\s\S]*?<\/section>/, '');
  }

  await clickJobfill('.fill.show .go');
  await expect(page.locator('#first')).toHaveValue('Ada');
  await expect(page.locator('#first')).toHaveAttribute('data-react-value', 'Ada');
  await expect(page.locator('#country')).toHaveText('Deutschland');
  await expect(page.locator('#city')).toHaveValue('Berlin');
  await expect(page.locator('#phone')).toHaveValue('1512345678');
  await expect(page.locator('#source--source + ul')).toHaveText('LinkedIn');
  await expect(page.getByRole('heading', { name: 'Meine Informationen' })).toBeVisible();
  await expect(page.locator('#authorized-yes')).not.toBeChecked();

  // The panel has no tab of its own any more: the popup opens it with one worker message to the tab.
  await worker.evaluate(async (target) => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((candidate) => candidate.url === target || candidate.pendingUrl === target);
    if (tab?.id != null) await chrome.tabs.sendMessage(tab.id, { type: 'open-panel' }, { frameId: 0 });
  }, url);
  await expect.poll(panelHtml).toContain('Vorname');
  await page.getByRole('button', { name: 'Speichern und weiter' }).click();
  await expect(page.getByRole('heading', { name: 'Bewerbungsfragen' })).toBeVisible();
  await expect(page).toHaveURL(url);
  await expect.poll(panelHtml).toContain('Frühestmöglicher Eintrittstermin');
  await expect.poll(panelSectionsHtml).not.toContain('Vorname');
  await clickJobfill('[aria-label="Close panel"]');

  await clickJobfill('.fill.show .go');
  await expect(page.locator('#authorized-yes')).toBeChecked();
  await expect(page.locator('#sponsorship')).toHaveText('Nein');
  await expect(page.locator('#start-dateSectionMonth-input')).toHaveValue('06');
  await expect(page.locator('#start-dateSectionYear-input')).toHaveValue('2027');
  await expect(page.locator('#terms')).toHaveCSS('outline-color', 'rgb(217, 154, 30)');
  await expect(page.locator('#terms')).not.toBeChecked();
  await expect(page.locator('#questions')).not.toHaveAttribute('data-submitted', 'true');
  await expect.poll(() => worker.evaluate(async () => {
    const { applications } = await chrome.storage.local.get('applications');
    return Array.isArray(applications) ? applications[0]?.status : undefined;
  })).toBe('filled');
});
