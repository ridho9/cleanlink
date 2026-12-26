// A CONNECT proxy that lets the bot reach Instagram from a home connection.
//
// Instagram walls the bot host's datacenter IP off at times: on 2026-12-20 its
// embed page redirected the VPS to the login page and yt-dlp got HTTP 429,
// while a home IP got the payload every time. The bot sends its Instagram page
// requests here when INSTAGRAM_PROXY names this proxy (see SETUP.md).
//
// Only tunnels to Instagram are opened, so this is no open proxy even to the
// tailnet. Traffic stays TLS end to end: the proxy never sees it in clear text.

import { createServer, type Server } from 'node:http';
import { connect } from 'node:net';

/** The hosts the bot and yt-dlp ask for an Instagram post. */
const INSTAGRAM = new Set(['www.instagram.com:443', 'i.instagram.com:443']);

/** A tunnel idle this long is closed, so a dead peer does not hold a socket. */
const IDLE_MS = 120_000;

export function createProxy(allowed: ReadonlySet<string> = INSTAGRAM): Server {
  const server = createServer((_req, res) => {
    res.writeHead(405, { allow: 'CONNECT' }).end();
  });

  server.on('connect', (req, _duplex, head) => {
    const target = req.url ?? '';
    const client = req.socket;
    const peer = client.remoteAddress;
    if (!allowed.has(target)) {
      console.log(`[proxy] refused ${target} for ${peer}`);
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }

    const colon = target.lastIndexOf(':');
    let open = false;
    const upstream = connect(Number(target.slice(colon + 1)), target.slice(0, colon), () => {
      open = true;
      // One line per tunnel: the journal shows the bot uses the proxy.
      console.log(`[proxy] ${target} for ${peer}`);
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.setTimeout(IDLE_MS, () => upstream.destroy());
    upstream.on('error', (error) => {
      console.log(`[proxy] ${target} for ${peer} failed: ${error.message}`);
      if (open) client.destroy();
      else client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
    });
    // Not destroy(): the site closes as soon as it has sent its answer, and the
    // last of it can still wait here for a slower link to the bot.
    upstream.on('close', () => client.destroySoon());
    client.setTimeout(IDLE_MS, () => client.destroy());
    client.on('error', () => upstream.destroy());
    client.on('close', () => upstream.destroy());
  });

  return server;
}

if (import.meta.main) {
  const host = process.env.PROXY_HOST ?? '127.0.0.1';
  const port = Number(process.env.PROXY_PORT ?? 47813);
  createProxy().listen(port, host, () => console.log(`[proxy] listening on ${host}:${port}`));
}
