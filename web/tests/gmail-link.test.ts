import { describe, expect, it } from 'vitest';
import { gmailJobSearchUrl, gmailMessageUrl, gmailSearchUrl } from '@/lib/gmail-link';

describe('Gmail message links', () => {
  it('opens the connected mailbox and the message by id', () => {
    expect(gmailMessageUrl('18abc/def+', 'owner+tag@example.com')).toBe(
      'https://mail.google.com/mail/?authuser=owner%2Btag%40example.com#all/18abc%2Fdef%2B',
    );
  });

  it('leaves the account to Gmail when the mailbox is not known', () => {
    expect(gmailMessageUrl('18abcDEF', '')).toBe('https://mail.google.com/mail/#all/18abcDEF');
    expect(gmailMessageUrl('18abcDEF', '   ')).toBe('https://mail.google.com/mail/#all/18abcDEF');
  });

  it('keeps a fixed Gmail origin even when the id looks like a URL', () => {
    expect(gmailMessageUrl('javascript:alert(1)', 'owner@example.com')).toBe(
      'https://mail.google.com/mail/?authuser=owner%40example.com#all/javascript%3Aalert(1)',
    );
  });

  it('searches the connected mailbox for a subject and sender', () => {
    const url = new URL(gmailSearchUrl({ subject: 'Your "Engineer" application', from: 'Jobs <jobs@example.com>' }, 'owner+tag@example.com')!);
    expect(url.searchParams.get('authuser')).toBe('owner+tag@example.com');
    expect(decodeURIComponent(url.hash)).toBe('#search/in:anywhere subject:"Your Engineer application" from:jobs@example.com');
  });

  it('omits the search link when no subject or sender was saved', () => {
    expect(gmailSearchUrl({ subject: '', from: '' })).toBeNull();
  });

  it('searches the connected mailbox for a job company', () => {
    const url = new URL(gmailJobSearchUrl({ company: 'Acme "GmbH"\n' }, 'owner@example.com')!);
    expect(url.searchParams.get('authuser')).toBe('owner@example.com');
    expect(decodeURIComponent(url.hash)).toBe('#search/in:anywhere "Acme GmbH"');
  });

  it('omits the company search when the job has no company', () => {
    expect(gmailJobSearchUrl({ company: '  ' })).toBeNull();
  });
});
