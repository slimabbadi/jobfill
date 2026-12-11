import { beforeEach, describe, expect, it, vi } from 'vitest';

const { requireOwner, moveJobs, ignoreEmails, addFoundGroups } = vi.hoisted(() => ({
  requireOwner: vi.fn(),
  moveJobs: vi.fn(),
  ignoreEmails: vi.fn(),
  addFoundGroups: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/auth', () => ({ requireOwner }));
vi.mock('@/lib/db', () => ({ db: {} }));
vi.mock('@/lib/bulk', async (original) => ({
  ...(await original<typeof import('@/lib/bulk')>()),
  moveJobs,
  ignoreEmails,
  addFoundGroups,
}));

const actions = await import('@/lib/bulk-actions');

beforeEach(() => {
  vi.clearAllMocks();
  requireOwner.mockResolvedValue(undefined);
  moveJobs.mockResolvedValue({ moved: [] });
});

describe('bulk actions are owner-only and validate what they are sent', () => {
  it('stops a stranger before touching any data', async () => {
    requireOwner.mockRejectedValue(new Error('NEXT_REDIRECT'));
    await expect(actions.bulkMoveJobsAction(['a'], 'offer')).rejects.toThrow('NEXT_REDIRECT');
    await expect(actions.bulkDeleteJobsAction(['a'])).rejects.toThrow('NEXT_REDIRECT');
    await expect(actions.bulkIgnoreEmailsAction(['a'], 'pending')).rejects.toThrow('NEXT_REDIRECT');
    expect(moveJobs).not.toHaveBeenCalled();
  });

  it('removes duplicate ids before moving', async () => {
    await actions.bulkMoveJobsAction(['a', 'b', 'a'], 'offer');
    expect(moveJobs).toHaveBeenCalledWith({}, ['a', 'b'], 'offer');
  });

  it('refuses an empty list, too many ids, and an unknown status', async () => {
    await expect(actions.bulkMoveJobsAction([], 'offer')).rejects.toThrow();
    const many = Array.from({ length: 501 }, (_, i) => `job-${i}`);
    await expect(actions.bulkMoveJobsAction(many, 'offer')).rejects.toThrow();
    await expect(actions.bulkMoveJobsAction(['a'], 'archived')).rejects.toThrow();
    expect(moveJobs).not.toHaveBeenCalled();
  });

  it('refuses a list state it does not know', async () => {
    await expect(actions.bulkIgnoreEmailsAction(['a'], 'accepted')).rejects.toThrow();
    expect(ignoreEmails).not.toHaveBeenCalled();
  });

  it('needs a company to add a found application', async () => {
    await expect(actions.bulkAddFoundAction([{ ids: ['e1'], company: '  ', role: '' }])).rejects.toThrow();
    expect(addFoundGroups).not.toHaveBeenCalled();
  });
});
