import { expect, it } from 'vitest';
import { ignoreMissingReceiver, isMissingReceiver } from '../src/lib/messaging';

it('treats only a missing content script as nothing to fill', () => {
  expect(isMissingReceiver(new Error('Could not establish connection. Receiving end does not exist.'))).toBe(true);
  expect(isMissingReceiver(new Error('Receiving end does not exist'))).toBe(true);
  // A content script that got the request and then failed, for example on a storage write.
  expect(isMissingReceiver(new Error('QUOTA_BYTES quota exceeded'))).toBe(false);
  expect(isMissingReceiver(new Error('The message port closed before a response was received.'))).toBe(false);
  expect(isMissingReceiver('Receiving end does not exist')).toBe(false);
});

it('drops the missing-receiver error and rethrows every other', async () => {
  await expect(Promise.reject(new Error('Could not establish connection. Receiving end does not exist.')).catch(ignoreMissingReceiver)).resolves.toBeUndefined();
  const failure = new Error('QUOTA_BYTES quota exceeded');
  await expect(Promise.reject(failure).catch(ignoreMissingReceiver)).rejects.toBe(failure);
});
