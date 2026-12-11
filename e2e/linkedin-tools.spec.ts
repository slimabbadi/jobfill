import { fileURLToPath } from 'node:url';
import { LINKEDIN_HOST } from '../src/lib/linkedin-match';
import { expect, test, turnOnSync } from './fixtures';
import { seedJob } from './seed';

const origin = `https://www.${LINKEDIN_HOST}`;
const jobsPage = `${origin}/jobs/search/?currentJobId=101`;
const fixture = fileURLToPath(new URL('../tests/fixtures/linkedin-jobs.html', import.meta.url));
const badge = '[data-jobfill-linkedin-badge]';

test('LinkedIn highlighting follows the Tools preference, navigation, and job sync in an open tab', async ({
  context, extensionId, server, token,
}) => {
  // Serve static HTML to the production match pattern and block every other request to this origin.
  await context.route(`${origin}/**`, (route) =>
    route.request().url() === jobsPage ? route.fulfill({ path: fixture }) : route.abort());
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html`);

  const addJob = async (id: string, company: string, role: string, status: 'applied' | 'rejected') => {
    await dashboard.getByRole('button', { name: 'Add job' }).click();
    const drawer = dashboard.getByRole('dialog', { name: 'Add a job' });
    await drawer.getByLabel('Link to the posting').fill(`${origin}/jobs/view/${id}`);
    await drawer.getByLabel('Company').fill(company);
    await drawer.getByLabel('Role').fill(role);
    await drawer.getByLabel('Status').selectOption(status);
    await drawer.getByRole('button', { name: 'Add job' }).click();
    await expect(drawer).toBeHidden();
  };
  await addJob('101', 'Example Systems', 'Platform Engineer', 'applied');
  await addJob('202', 'Example Labs', 'Research Engineer', 'rejected');
  await addJob('909', 'Example Studio', 'UX Researcher', 'rejected');

  const jobs = await context.newPage();
  await jobs.goto(jobsPage);
  const detail = jobs.locator('article').locator(badge);
  const firstCard = jobs.getByRole('listitem').filter({ hasText: 'Platform Engineer' });
  const rejectedCard = jobs.getByRole('listitem').filter({ hasText: 'Research Engineer' });
  const companyCard = jobs.getByRole('listitem').filter({ hasText: 'Product Designer' });

  await dashboard.getByRole('link', { name: 'Tools', exact: true }).click();
  await expect(dashboard.getByRole('heading', { name: 'Tools' })).toBeVisible();
  const toggle = dashboard.getByRole('checkbox', { name: 'LinkedIn job highlighter' });
  await expect(toggle).not.toBeChecked();
  await expect(jobs.locator(badge)).toHaveCount(0);

  await toggle.check();
  await expect(firstCard.locator(badge)).toHaveText(/^Applied/);
  await expect(rejectedCard.locator(badge)).toHaveText(/^Rejected/);
  await expect(companyCard.locator(badge)).toHaveText('Rejected here before');
  await expect(companyCard).not.toHaveCSS('background-image', /linear-gradient/);
  await expect(detail).toHaveText(/^Applied/);
  await expect(firstCard.locator(badge)).toHaveCSS('pointer-events', 'none');
  await expect(firstCard).toHaveCSS('background-image', /linear-gradient/);
  await expect(firstCard).toHaveCSS('box-shadow', 'rgb(92, 157, 250) 4px 0px 0px 0px inset');
  await expect(rejectedCard).toHaveCSS('box-shadow', 'rgb(242, 114, 127) 4px 0px 0px 0px inset');
  await expect(companyCard).toHaveCSS('box-shadow', /4px 0px 0px 0px inset/);
  await expect(firstCard.locator(badge)).not.toHaveCSS('color', await jobs.locator('body').evaluate((body) => getComputedStyle(body).color));

  await dashboard.screenshot({ path: 'e2e/output/tools/tools-page.png' });
  await jobs.emulateMedia({ colorScheme: 'light' });
  await jobs.screenshot({ path: 'e2e/output/tools/linkedin-highlight-light.png' });
  await jobs.emulateMedia({ colorScheme: 'dark' });
  await jobs.screenshot({ path: 'e2e/output/tools/linkedin-highlight-dark.png' });

  await jobs.evaluate(() => history.pushState({}, '', '?currentJobId=202'));
  await expect(detail).toHaveCount(0);
  await jobs.getByRole('heading', { level: 1 }).getByRole('link').evaluate((link) => {
    link.setAttribute('href', '/jobs/view/202');
    link.textContent = 'Research Engineer';
  });
  await expect(detail).toHaveText(/^Rejected/);

  await jobs.evaluate(() => history.pushState({}, '', '/feed/'));
  await expect(jobs.locator(badge)).toHaveCount(0);
  await jobs.evaluate(() => history.pushState({}, '', '/jobs/collections/recommended/?currentJobId=202'));
  await expect(detail).toHaveText(/^Rejected/);

  const newCard = jobs.getByRole('listitem').filter({ hasText: 'Product Designer' });
  await newCard.evaluate((card, posting) => {
    const title = card.querySelector('a');
    const company = card.querySelector('p');
    if (title) title.textContent = posting.title;
    if (company) company.textContent = posting.company;
  }, seedJob);
  const syncedCard = jobs.getByRole('listitem').filter({ hasText: seedJob.title });
  await expect(syncedCard.locator(badge)).toHaveCount(0);

  await turnOnSync(dashboard, server, token);
  await expect(syncedCard.locator(badge)).toHaveText('Possibly applied · Open in Jobfill');
  await expect(syncedCard.locator(badge).getByRole('link', { name: 'Open in Jobfill' }))
    .toHaveAttribute('href', `${new URL(server).origin}/jobs/${seedJob.id}`);
  await jobs.emulateMedia({ colorScheme: 'light' });
  await syncedCard.screenshot({ path: 'e2e/output/tools/linkedin-highlight-link.png' });

  await dashboard.getByRole('link', { name: 'Tools', exact: true }).click();
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await expect(jobs.locator(badge)).toHaveCount(0);
  await expect(jobs.locator('[data-jobfill-linkedin-status]')).toHaveCount(0);
  await expect(firstCard.getByRole('link', { name: 'Platform Engineer' })).toHaveAttribute('href', '/jobs/view/101');
});
