import { describe, expect, it } from 'vitest';
import { detectAts, extractJob, looksLikeConfirmation, urlKey } from '../src/lib/job';
import { WORKDAY_MATCHES } from '../src/lib/workday-hosts';
import { createLinkedInMatcher, isLinkedInJobsPage, linkedInJobId, LINKEDIN_HOST } from '../src/lib/linkedin-match';

function doc(html: string, title = ''): Document {
  const d = document.implementation.createHTMLDocument(title);
  d.body.innerHTML = html;
  return d;
}

describe('urlKey', () => {
  it('treats the description, form and confirmation of one posting as the same job', () => {
    const base = urlKey('https://jobs.lever.co/spotify/1234-abcd');
    expect(urlKey('https://jobs.lever.co/spotify/1234-abcd/apply')).toBe(base);
    expect(urlKey('https://jobs.lever.co/spotify/1234-abcd/thanks')).toBe(base);
    expect(urlKey('https://jobs.lever.co/spotify/1234-abcd/?utm_source=linkedin')).toBe(base);
    expect(urlKey('https://jobs.lever.co/spotify/9999')).not.toBe(base);
  });

  it('keeps the query parameters that identify a posting', () => {
    expect(urlKey('https://boards.greenhouse.io/embed/job_app?for=stripe&token=123')).toBe(
      'boards.greenhouse.io/embed/job_app?token=123&for=stripe',
    );
    expect(urlKey('https://stripe.com/jobs?gh_jid=1')).not.toBe(urlKey('https://stripe.com/jobs?gh_jid=2'));
  });

  it('loads the Workday content script on exactly the hosts detected as Workday', () => {
    for (const pattern of WORKDAY_MATCHES) {
      const host = /^\*:\/\/\*\.([^/]+)\/\*$/.exec(pattern)?.[1];
      expect(host).toBeDefined();
      expect(detectAts(new URL(`https://disney.wd5.${host}/en-US/careers`))?.ats.name).toBe('Workday');
    }
    expect(WORKDAY_MATCHES).toHaveLength(2);
    expect(detectAts(new URL('https://jobs.lever.co/spotify/1234'))?.ats.name).not.toBe('Workday');
  });

  it('strips Workday apply steps', () => {
    expect(urlKey('https://disney.wd5.myworkdayjobs.com/en-US/disneycareer/job/Burbank/Engineer_10001/apply/applyManually')).toBe(
      'disney.wd5.myworkdayjobs.com/en-us/disneycareer/job/burbank/engineer_10001',
    );
  });
});

describe('extractJob', () => {
  it('prefers JSON-LD JobPosting data', () => {
    const d = doc(
      `<script type="application/ld+json">${JSON.stringify({
        '@context': 'https://schema.org',
        '@graph': [
          {
            '@type': 'JobPosting',
            title: 'Backend Engineer',
            hiringOrganization: { '@type': 'Organization', name: 'Stripe' },
            jobLocation: { address: { addressLocality: 'Dublin', addressCountry: 'IE' } },
          },
        ],
      })}</script><h1>Something else</h1>`,
    );
    const job = extractJob(d, 'https://job-boards.greenhouse.io/stripe/jobs/123');
    expect(job).toMatchObject({ title: 'Backend Engineer', company: 'Stripe', location: 'Dublin, IE', source: 'Greenhouse' });
  });

  it('reads Greenhouse page titles', () => {
    const job = extractJob(doc('', 'Job Application for Product Designer at Notion'), 'https://boards.greenhouse.io/notion/jobs/1');
    expect(job).toMatchObject({ title: 'Product Designer', company: 'Notion' });
  });

  it('falls back to the URL slug for the company', () => {
    const job = extractJob(doc('<h1>Senior ML Engineer</h1>'), 'https://jobs.ashbyhq.com/linear-app/abc');
    expect(job).toMatchObject({ title: 'Senior ML Engineer', company: 'Linear App', source: 'Ashby' });
  });
});

describe('looksLikeConfirmation', () => {
  it('spots thank-you pages', () => {
    expect(looksLikeConfirmation(doc('<h2>Thank you for applying!</h2>'))).toBe(true);
    expect(looksLikeConfirmation(doc('<h2>Apply for this job</h2>'))).toBe(false);
  });
});

describe('matching a LinkedIn posting', () => {
  const origin = `https://www.${LINKEDIN_HOST}`;
  const job = {
    id: 'job-1',
    company: 'Müller & Söhne',
    title: 'Platform Engineer',
    status: 'applied' as const,
    url: 'https://jobs.example.com/platform',
    urlKey: 'jobs.example.com/platform',
    history: [],
    updatedAt: 0,
  };
  const posting = { id: '101', company: 'Mueller & Soehne', title: 'PLATFORM ENGINEER!' };

  it('prefers the posting ID from the full URL or a scheme-less URL key to the name', () => {
    const direct = { ...job, url: `${origin}/jobs/view/platform-engineer-101/`, company: 'Different name' };
    const keyOnly = { ...job, url: '', urlKey: `${LINKEDIN_HOST}/jobs/search?currentJobId=101` };
    expect(createLinkedInMatcher([job, direct])(posting)).toEqual({ confidence: 'id', job: direct });
    expect(createLinkedInMatcher([job, keyOnly])(posting)).toEqual({ confidence: 'id', job: keyOnly });
    expect(linkedInJobId(`${origin}/jobs/view/101?currentJobId=202`)).toBe('101');
    expect(linkedInJobId('https://example.com/jobs/search?currentJobId=101')).toBeUndefined();
  });

  it('recognizes the search-results page LinkedIn introduced in 2026', () => {
    expect(isLinkedInJobsPage(new URL(`${origin}/jobs/search-results/?keywords=x`))).toBe(true);
    expect(linkedInJobId(`${origin}/jobs/search-results/?currentJobId=101&keywords=x`)).toBe('101');
  });

  it('treats a unique, normalized company and title match as possible', () => {
    expect(createLinkedInMatcher([job])(posting)).toEqual({ confidence: 'name', job });
  });

  it('matches a job imported from mail that keeps no posting link, past a gender marker', () => {
    const imported = { ...job, url: '', urlKey: '', status: 'applied' as const };
    expect(createLinkedInMatcher([imported])({ ...posting, title: 'Platform Engineer (m/w/d)' })).toEqual({
      confidence: 'name',
      job: imported,
    });
    expect(createLinkedInMatcher([imported])({ ...posting, title: 'Platform Engineer (all genders)' })).toEqual({
      confidence: 'name',
      job: imported,
    });
    // A different role is still a different job: at most the weaker company hint, never this posting.
    expect(createLinkedInMatcher([imported])({ ...posting, title: 'Senior Platform Engineer' })?.confidence).toBe('company');
  });

  it('ignores the company’s legal form, which LinkedIn and employer pages write differently', () => {
    const imported = { ...job, company: 'Knots GmbH', url: '', urlKey: '' };
    expect(createLinkedInMatcher([imported])({ company: 'Knots', title: 'Platform Engineer' })).toEqual({
      confidence: 'name',
      job: imported,
    });
    const group = { ...job, company: 'Bahn AG & Co. KG' };
    expect(createLinkedInMatcher([group])({ company: 'Bahn', title: 'Platform Engineer' })).toEqual({
      confidence: 'name',
      job: group,
    });
    // A company whose whole name is a legal form is left alone.
    const sas = { ...job, company: 'SAS GmbH' };
    expect(createLinkedInMatcher([sas])({ company: 'SAS', title: 'Platform Engineer' })).toEqual({
      confidence: 'name',
      job: sas,
    });
    expect(createLinkedInMatcher([{ ...job, company: 'SAS' }])({ company: 'SAS', title: 'Platform Engineer' })).toEqual({
      confidence: 'name',
      job: { ...job, company: 'SAS' },
    });
  });

  it('reads posting IDs from LinkedIn’s notification links', () => {
    expect(linkedInJobId(`${origin}/comm/jobs/view/101/?trk=eml-email`)).toBe('101');
    expect(linkedInJobId(`www.${LINKEDIN_HOST}/comm/jobs/view/platform-engineer-101`)).toBe('101');
    expect(linkedInJobId('https://example.com/comm/jobs/view/101')).toBeUndefined();
  });

  it('skips unrelated companies and falls back to the company for fuzzy titles', () => {
    const match = createLinkedInMatcher([job]);
    expect(match({ ...posting, company: 'Example.com' })).toBeUndefined();
    expect(match({ ...posting, title: 'Senior Platform Engineer' })).toEqual({ confidence: 'company', job });
    expect(match({ ...posting, title: 'Platform Engineering' })).toEqual({ confidence: 'company', job });
  });

  it('falls back to the company for ambiguous names and two different LinkedIn posting IDs', () => {
    const other = { ...job, url: 'https://jobs.example.com/another' };
    expect(createLinkedInMatcher([job, other])(posting)).toEqual({ confidence: 'company', job });
    const elsewhere = { ...job, url: `${origin}/jobs/view/202` };
    expect(createLinkedInMatcher([elsewhere])(posting)).toEqual({ confidence: 'company', job: elsewhere });
  });

  it('tags the company with its latest applied or rejected job and ignores other statuses', () => {
    const rejected = { ...job, title: 'Data Engineer', status: 'rejected' as const, updatedAt: 2 };
    const saved = { ...job, title: 'SRE', status: 'saved' as const, updatedAt: 3 };
    const role = { ...posting, title: 'Designer' };
    expect(createLinkedInMatcher([job, rejected, saved])(role)).toEqual({ confidence: 'company', job: rejected });
    expect(createLinkedInMatcher([saved])(role)).toBeUndefined();
  });

  it('keeps the applied row when the same posting is also tracked without an applied status', () => {
    const saved = { ...job, url: `${origin}/jobs/view/101`, status: 'saved' as const, updatedAt: 2 };
    expect(createLinkedInMatcher([job, saved])(posting)).toEqual({ confidence: 'name', job });
    // A newer save next to an older application is still one posting: the application is what counts.
    const applied = { ...job, url: `${origin}/jobs/view/101`, updatedAt: 1 };
    const later = { ...applied, status: 'saved' as const, updatedAt: 3 };
    expect(createLinkedInMatcher([applied, later])(posting)).toEqual({ confidence: 'id', job: applied });
  });

  it('leaves a posting tracked only as saved or filled unmarked', () => {
    const saved = { ...job, status: 'saved' as const };
    const filled = { ...job, status: 'filled' as const, updatedAt: 1 };
    expect(createLinkedInMatcher([saved, filled])(posting)).toBeUndefined();
  });
});
