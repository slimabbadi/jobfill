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

  it('uses the company when this posting is tracked without an applied or rejected status', () => {
    const saved = { ...job, url: `${origin}/jobs/view/101`, status: 'saved' as const, updatedAt: 1 };
    expect(createLinkedInMatcher([job, saved])(posting)).toEqual({ confidence: 'company', job });
    expect(createLinkedInMatcher([{ ...job, status: 'saved' as const }])(posting)).toBeUndefined();
  });
});
