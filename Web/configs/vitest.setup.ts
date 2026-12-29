import '@testing-library/jest-dom';
import { afterAll, afterEach } from 'vitest';
import pt from '../src/i18n/ptBR';
import { installNetworkGuard, takeBlockedAttempts } from './networkGuard';

installNetworkGuard();

const failOnBlockedAttempts = () => {
  const attempts = takeBlockedAttempts();
  if (attempts.length) throw new Error(`A test tried to reach the network: ${[...new Set(attempts)].join(', ')}`);
};
afterEach(failOnBlockedAttempts);
afterAll(failOnBlockedAttempts);

globalThis.Lang = pt;
