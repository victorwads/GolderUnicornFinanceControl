/**
 * Tests must never leave the machine: they once ran against the production project. Every way out
 * fails here. Libraries often swallow and retry a failed connection, so each attempt is also kept and
 * fails the test afterwards, see vitest.setup.ts.
 */
import net from 'node:net';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]', '::ffff:127.0.0.1']);
const blocked: string[] = [];

const isLocalHost = (host: string) => LOCAL_HOSTS.has(host.toLowerCase()) || host.toLowerCase().endsWith('.localhost');

/** Returns the attempts since the last call. */
export function takeBlockedAttempts(): string[] {
  return blocked.splice(0);
}

function refuse(target: string): Error {
  blocked.push(target);
  return new Error(`Network blocked in tests: ${target}. Mock the service; only localhost may be reached.`);
}

/** Relative addresses are of the page, and data: or blob: do not use the network. */
function checkUrl(value: unknown): Error | null {
  const raw = typeof value === 'object' && value && 'url' in value ? String(value.url) : String(value);
  const url = new URL(raw, globalThis.location?.href ?? 'http://localhost/');
  if (!/^(https?|wss?):$/.test(url.protocol) || isLocalHost(url.hostname)) return null;
  return refuse(url.origin);
}

/** Test files of the node environment do not have it. */
function guardXhr(): void {
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
    const error = checkUrl(url);
    if (error) throw error;
    return (open as (...args: unknown[]) => void).call(this, method, url, ...rest);
  } as typeof open;
}

export function installNetworkGuard(): void {
  const fetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const error = checkUrl(input);
    return error ? Promise.reject(error) : fetch(input, init);
  };

  if (globalThis.XMLHttpRequest) guardXhr();

  for (const name of ['WebSocket', 'EventSource'] as const) {
    const Original = (globalThis as Record<string, any>)[name];
    if (!Original) continue;
    (globalThis as Record<string, any>)[name] = class extends Original {
      constructor(url: string | URL, options?: unknown) {
        const error = checkUrl(url);
        if (error) throw error;
        super(url, options);
      }
    };
  }

  // Firestore under Node does not use the above: it opens sockets, as anything else does in the end
  const connect = net.Socket.prototype.connect as (...args: unknown[]) => net.Socket;
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    const host = hostOf(args);
    if (host !== null && !isLocalHost(host)) throw refuse(host);
    return connect.apply(this, args);
  } as typeof net.Socket.prototype.connect;
}

/** Host of the arguments of Socket.connect(), null for a local pipe. */
function hostOf(args: unknown[]): string | null {
  // net.connect() passes its arguments already normalized, in an array
  const [first, second] = Array.isArray(args[0]) ? args[0] : args;
  if (typeof first === 'object' && first) {
    const { path, host } = first as { path?: string; host?: string };
    return path ? null : host || 'localhost';
  }
  if (typeof first === 'string' && !/^\d+$/.test(first)) return null;
  return typeof second === 'string' ? second : 'localhost';
}
