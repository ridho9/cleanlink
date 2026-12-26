import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { connect, createServer as createTcpServer, type AddressInfo, type Server as TcpServer } from 'node:net';
import type { Duplex } from 'node:stream';
import test, { type TestContext } from 'node:test';
import { setTimeout } from 'node:timers/promises';

import { createProxy } from '../scripts/instagram-proxy.ts';
import { fetchVia, proxyFrom } from '../src/cards/shared.ts';

async function listen(t: TestContext, server: Server | TcpServer): Promise<string> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return `127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** A site that names the path it was asked for. */
const site = (t: TestContext) => listen(t, createServer((req, res) => res.end(`site ${req.url}`)));

/** A fetch through a proxy at `proxyHost`, going to `direct` when that fails. */
function via(t: TestContext, proxyHost: string, direct: typeof fetch) {
  const proxy = proxyFrom(`http://${proxyHost}`);
  t.after(() => proxy.dispatcher.close());
  return fetchVia(proxy, direct);
}

const direct = (async () => new Response('direct')) as unknown as typeof fetch;

test('an allowed host is reached through the proxy', async (t) => {
  const target = await site(t);
  const proxied = via(t, await listen(t, createProxy(new Set([target]))), direct);

  const res = await proxied(`http://${target}/p/abc/`);
  assert.equal(await res.text(), 'site /p/abc/');
});

test('the proxy refuses any other host, and the request goes direct', async (t) => {
  const target = await site(t);
  const proxied = via(t, await listen(t, createProxy(new Set(['www.instagram.com:443']))), direct);

  const res = await proxied(`http://${target}/`);
  assert.equal(await res.text(), 'direct');
});

test('a proxy that is down sends the request direct', async (t) => {
  // A port that was just free: nothing listens there.
  const closed = createServer();
  const down = await listen(t, closed);
  closed.close();
  await once(closed, 'close');
  const target = await site(t);
  const proxied = via(t, down, direct);

  const res = await proxied(`http://${target}/`);
  assert.equal(await res.text(), 'direct');
});

test('a deadline that passed is not retried direct', async (t) => {
  const target = await site(t);
  let directCalls = 0;
  const counting = (async () => {
    directCalls += 1;
    return new Response('direct');
  }) as unknown as typeof fetch;
  const proxied = via(t, await listen(t, createProxy(new Set([target]))), counting);

  await assert.rejects(proxied(`http://${target}/`, { signal: AbortSignal.abort() }));
  assert.equal(directCalls, 0);
});

test('a proxy that failed is not asked again for the next requests', async (t) => {
  const target = await site(t);
  const server = createProxy(new Set(['www.instagram.com:443']));
  let tunnels = 0;
  server.on('connect', () => (tunnels += 1));
  const proxied = via(t, await listen(t, server), direct);

  await proxied(`http://${target}/`);
  assert.equal(tunnels, 1);
  const answers = await Promise.all([proxied(`http://${target}/a`), proxied(`http://${target}/b`)]);
  assert.deepEqual(await Promise.all(answers.map((res) => res.text())), ['direct', 'direct']);
  assert.equal(tunnels, 1, 'no new tunnel was asked for');
});
test('a slow reader gets the whole answer after the site has closed', async (t) => {
  // yt-dlp asks with `Connection: close`: the site closes as soon as it has
  // sent the page. The site here closes at the moment the reader's link is full
  // and the last piece still waits in the proxy.
  let inProxy: Duplex | undefined;
  let sent = 0;
  const target = await listen(t, createTcpServer(async (socket) => {
    while (!inProxy!.writableLength) {
      sent += 16_384;
      socket.write(Buffer.alloc(16_384));
      await setTimeout(1);
    }
    socket.end();
  }));
  const proxy = createProxy(new Set([target]));
  proxy.on('connect', (_req, socket) => (inProxy = socket));
  const proxyHost = await listen(t, proxy);

  const client = connect(Number(proxyHost.split(':')[1]), '127.0.0.1');
  client.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
  // Nothing is read until the site is done and the proxy has seen it close.
  while (!inProxy?.writableLength) await setTimeout(1);
  await setTimeout(50);

  let received = 0;
  client.on('data', (chunk) => (received += chunk.length));
  await once(client, 'close');
  assert.equal(received - 'HTTP/1.1 200 Connection Established\r\n\r\n'.length, sent);
});
