import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const getDoc = vi.hoisted(() => vi.fn());
const getDocFromCache = vi.hoisted(() => vi.fn());
vi.mock('firebase/firestore', () => ({ getFirestore: () => ({}), collection: (_: unknown, path: string) => path, doc: (...path: string[]) => path.join('/'), getDoc, getDocFromCache }));
import { checkLocalCache, endSession, forgetUserDocument, readUserDocument } from './userDocument';

beforeEach(() => {
  vi.useFakeTimers();
  forgetUserDocument();
  endSession();
  localStorage.clear();
  getDocFromCache.mockReset().mockImplementation(async () => ({ exists: () => true }));
  getDoc.mockReset().mockImplementation(async (path: string) => ({ path }));
});
afterEach(() => { vi.useRealTimers(); });

it('is read once for everything that asks for it at the start', async () => {
  const [first] = await Promise.all([readUserDocument('a'), readUserDocument('a')]);
  expect(await readUserDocument('a')).toBe(first);
  expect(getDoc).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(10_000);
  await readUserDocument('a');
  expect(getDoc).toHaveBeenCalledTimes(2);
});

it('is not shared with another person, after a change or after a failure', async () => {
  await readUserDocument('a');
  expect(await readUserDocument('b')).toEqual({ path: 'Users/b' });
  forgetUserDocument();
  await readUserDocument('b');
  expect(getDoc).toHaveBeenCalledTimes(3);
  forgetUserDocument();
  getDoc.mockRejectedValueOnce(new Error('unavailable'));
  await expect(readUserDocument('b')).rejects.toThrow('unavailable');
  expect(await readUserDocument('b')).toEqual({ path: 'Users/b' });
});

const STATE = ['guapp_syncState.Users/a/Accounts', 'guapp_coverage.Users/a/AccountsRegistries'];
const record = () => [...STATE, 'guapp_financeDay'].forEach((key) => localStorage.setItem(key, '1'));

it('keeps what was noted as read while the document of the person is in the cache', async () => {
  record();
  await checkLocalCache('a');
  expect(Object.keys(localStorage).sort()).toEqual([...STATE, 'guapp_financeDay'].sort());
});

it('forgets it when the cache was erased, before the server puts the document back', async () => {
  record();
  getDocFromCache.mockRejectedValue(new Error('not in the cache'));
  await readUserDocument('a');
  expect(Object.keys(localStorage)).toEqual(['guapp_financeDay']);
  // The cache is asked first: the answer of the server would put the document in it
  expect(getDocFromCache.mock.invocationCallOrder[0]).toBeLessThan(getDoc.mock.invocationCallOrder[0]);
});

it('asks once in a session for each person, also at the first access', async () => {
  getDocFromCache.mockImplementation(async () => ({ exists: () => false }));
  await checkLocalCache('a');
  record();
  await checkLocalCache('a');
  expect(Object.keys(localStorage)).toHaveLength(3);
  await checkLocalCache('b');
  expect(Object.keys(localStorage)).toEqual(['guapp_financeDay']);
  expect(getDocFromCache).toHaveBeenCalledTimes(2);
});
