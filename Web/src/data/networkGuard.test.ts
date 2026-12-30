import net from 'node:net';
import { describe, expect, it } from 'vitest';
import { takeBlockedAttempts } from '../../configs/networkGuard';

const BLOCKED = 'Network blocked in tests';

describe('network guard of the tests', () => {
  it('refuses fetch to anywhere else', async () => {
    await expect(fetch('https://firestore.googleapis.com/v1/x')).rejects.toThrow(BLOCKED);
    await expect(fetch(new Request('http://example.com/a'))).rejects.toThrow(BLOCKED);
    expect(takeBlockedAttempts()).toEqual(['https://firestore.googleapis.com', 'http://example.com']);
  });

  it('refuses XMLHttpRequest and WebSocket to anywhere else', () => {
    expect(() => new XMLHttpRequest().open('GET', 'https://example.com')).toThrow(BLOCKED);
    expect(() => new WebSocket('wss://example.com/socket')).toThrow(BLOCKED);
    expect(takeBlockedAttempts()).toEqual(['https://example.com', 'wss://example.com']);
  });

  it.each([
    ['options', () => net.connect({ host: 'example.com', port: 443 })],
    ['port and host', () => new net.Socket().connect(443, 'example.com')],
    ['address', () => net.createConnection(443, '142.250.0.1')],
  ])('refuses a socket given by %s, as Firestore under Node opens', (_, open) => {
    expect(open).toThrow(BLOCKED);
    expect(takeBlockedAttempts()).toHaveLength(1);
  });

  it('lets this machine be reached', async () => {
    const server = net.createServer((socket) => socket.end('HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    await new Promise<void>((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1');
      socket.on('error', reject).on('close', () => resolve()).resume();
    });
    await new Promise((resolve) => server.close(resolve));
    new XMLHttpRequest().open('GET', '/relative');
    expect(() => new XMLHttpRequest().open('GET', 'http://localhost:8008')).not.toThrow();
    expect(takeBlockedAttempts()).toEqual([]);
  });
});
