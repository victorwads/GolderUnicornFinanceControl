import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RETRY_DELAYS_MS, retryWhileMissing } from './retryWhileMissing';

const HOUR = 60 * 60 * 1000;
let run: ReturnType<typeof vi.fn>;
let retry: ReturnType<typeof retryWhileMissing>;
const setOnline = (online: boolean) => {
  Object.defineProperty(navigator, 'onLine', { value: online, configurable: true });
  window.dispatchEvent(new Event(online ? 'online' : 'offline'));
};
const setVisible = (visible: boolean) => {
  Object.defineProperty(document, 'visibilityState', { value: visible ? 'visible' : 'hidden', configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
};

beforeEach(() => {
  vi.useFakeTimers();
  setOnline(true);
  setVisible(true);
  // The server goes on refusing
  run = vi.fn(() => { retry.setMissing(true); });
  retry = retryWhileMissing(run);
});
afterEach(() => {
  retry.stop();
  setOnline(true);
  setVisible(true);
  vi.useRealTimers();
});

it('waits more each time and gives up', () => {
  retry.setMissing(true);
  RETRY_DELAYS_MS.forEach((delay, index) => {
    vi.advanceTimersByTime(delay - 1);
    expect(run).toHaveBeenCalledTimes(index);
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(index + 1);
  });
  vi.advanceTimersByTime(24 * HOUR);
  // Coming back to the screen is not a new chance either
  setVisible(false);
  setVisible(true);
  vi.advanceTimersByTime(HOUR);
  expect(run).toHaveBeenCalledTimes(RETRY_DELAYS_MS.length);
});

it('asks at once when the internet is back, and again up to the limit', () => {
  setOnline(false);
  retry.setMissing(true);
  vi.advanceTimersByTime(HOUR);
  expect(run).not.toHaveBeenCalled();
  setOnline(true);
  expect(run).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(24 * HOUR);
  expect(run).toHaveBeenCalledTimes(1 + RETRY_DELAYS_MS.length);
});

it('is not asked more often by a connection that comes and goes', () => {
  retry.setMissing(true);
  for (let second = 0; second < 60; second++) {
    setOnline(false);
    setOnline(true);
    vi.advanceTimersByTime(1000);
  }
  expect(run.mock.calls.length).toBeLessThanOrEqual(13);
});

it('does nothing while hidden, after leaving the screen or when nothing is missing', () => {
  retry.setMissing(true);
  setVisible(false);
  vi.advanceTimersByTime(HOUR);
  setOnline(false);
  setOnline(true);
  expect(run).not.toHaveBeenCalled();
  setVisible(true);
  expect(run).toHaveBeenCalledTimes(1);

  retry.setMissing(false);
  setOnline(true);
  vi.advanceTimersByTime(HOUR);
  expect(run).toHaveBeenCalledTimes(1);

  retry.setMissing(true);
  retry.stop();
  // A read that ends after the screen was left
  retry.setMissing(true);
  setOnline(true);
  vi.advanceTimersByTime(HOUR);
  expect(run).toHaveBeenCalledTimes(1);
});
