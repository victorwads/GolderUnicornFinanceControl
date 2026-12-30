import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const getDoc = vi.hoisted(() => vi.fn());
vi.mock('firebase/firestore', () => ({ getFirestore: () => ({}), collection: (_: unknown, path: string) => path, doc: (...path: string[]) => path.join('/'), getDoc }));
import { forgetUserDocument, readUserDocument } from './userDocument';

beforeEach(() => {
  vi.useFakeTimers();
  forgetUserDocument();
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
