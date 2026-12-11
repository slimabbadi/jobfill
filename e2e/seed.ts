/** The one job on the server before the extension syncs. */
export const seedJob = {
  id: 'e2e-seeded-job',
  company: 'Seed Company',
  title: 'Seeded Engineer',
  location: 'Remote',
  url: 'https://jobs.example.com/seeded',
  urlKey: 'jobs.example.com/seeded',
  source: 'e2e',
  status: 'applied',
  notes: '',
} as const;

export function seedMutation(now = Date.now()) {
  return {
    kind: 'upsert',
    job: { ...seedJob, appliedAt: now, createdAt: now, updatedAt: now, history: [{ status: seedJob.status, at: now }] },
  };
}
