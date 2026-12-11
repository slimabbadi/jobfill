import { beforeEach, expect, it, vi } from 'vitest';

const storage = vi.hoisted(() => new Map<string, unknown>());
vi.mock('wxt/browser', () => ({
  browser: {
    storage: { local: {
      get: async (key: string) => ({ [key]: structuredClone(storage.get(key)) }),
      set: async (items: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(items)) storage.set(key, structuredClone(value));
      },
    } },
  },
}));
import { getAll, getProfile, updateProfile } from '../src/lib/store';
import { profileValue } from '../src/lib/fields';

beforeEach(() => storage.clear());

it('reads a restored profile with numbers and nulls as text the filler can use', async () => {
  storage.set('profile', { phone: 4915112345678, city: null, firstName: ' Lena ', salary: Number.NaN, consent: true });
  const { profile } = await getAll();
  expect(profile).toEqual({ phone: '4915112345678', firstName: ' Lena ' });
  expect(profileValue(profile, 'phone')).toBe('4915112345678');
  expect(profileValue(profile, 'location')).toBe('');
});

it('reads a damaged profile that is not an object as empty', async () => {
  storage.set('profile', ['Lena']);
  expect(await getProfile()).toEqual({});
});

it('saves only the fields given and keeps the rest of the stored profile', async () => {
  storage.set('profile', { firstName: 'Lena', city: 'Berlin' });
  await updateProfile({ firstName: 'Alex' });
  expect(storage.get('profile')).toEqual({ firstName: 'Alex', city: 'Berlin' });
});
