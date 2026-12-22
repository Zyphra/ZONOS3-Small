// node --test test/server.test.mjs — studio/server.mjs on real sockets against in-process fake upstreams.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('../server.mjs', import.meta.url));
const KEY = 'sekrit-key';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let tmp, dist, upstream, studio, deadStudio, deadPort;
const seen = { abortClosed: null, lastChunkSentAt: 0, upgradeHeaders: null };

/** Spawns server.mjs on an ephemeral port and resolves once it prints its listening line. */
async function startStudio(args) {
  const child = spawn(process.execPath, [SERVER, '--port', '0', '--dist', dist, ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ZONOS3_API_KEY: '', ZONOS3_UPSTREAM: '' },
  });
  let out = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (d) => (out += d));
  const port = await new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => {
      out += d;
      const m = /listening on http:\/\/[^:]+:(\d+)/.exec(out);
      if (m) resolve(Number(m[1]));
    });
    child.once('exit', (code) => reject(new Error(`server exited ${code}: ${out}`)));
  });
  return { child, port, output: () => out };
}

function request(port, opts = {}, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, agent: false, ...opts }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

before(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'zs-server-'));
  dist = path.join(tmp, 'dist');
  await mkdir(path.join(dist, 'assets'), { recursive: true });
  await writeFile(path.join(dist, 'index.html'), '<!doctype html><title>Zonos3 Studio</title>');
  await writeFile(path.join(dist, 'assets', 'index-abc123.js'), 'console.log(1);');
  await writeFile(path.join(tmp, 'secret.txt'), 'outside dist');
  const keyFile = path.join(tmp, 'key.txt');
  await writeFile(keyFile, `# studio key\n\n${KEY}\n`);

  upstream = http.createServer((req, res) => {
    if (req.url.startsWith('/v1/echo')) {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json', connection: 'x-hop', 'x-hop': '1', 'x-upstream': 'yes' });
        res.end(JSON.stringify({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() }));
      });
    } else if (req.url === '/v1/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      let i = 0;
      const tick = () => {
        res.write(`data: ${i}\n\n`);
        if (++i < 3) return setTimeout(tick, 50);
        seen.lastChunkSentAt = performance.now();
        res.end();
      };
      tick();
    } else if (req.url === '/v1/hang') {
      seen.abortClosed = new Promise((resolve) => res.on('close', () => resolve(true)));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: first\n\n');
    } else if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"status":"ok"}');
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  upstream.on('upgrade', (req, socket, head) => {
    seen.upgradeHeaders = req.headers;
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nX-Up: 1\r\n\r\n');
    if (head.length) socket.write(head);
    socket.on('data', (d) => socket.write(d));
    socket.on('error', () => socket.destroy());
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');

  const probe = http.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  deadPort = probe.address().port;
  await new Promise((r) => probe.close(r));

  studio = await startStudio([
    '--upstream', `http://127.0.0.1:${upstream.address().port}`, '--api-key-file', keyFile,
  ]);
  deadStudio = await startStudio(['--upstream', `http://user:pw@127.0.0.1:${deadPort}/`]);
});

after(async () => {
  for (const s of [studio, deadStudio]) {
    if (!s) continue;
    s.child.kill('SIGTERM');
    await once(s.child, 'exit');
  }
  upstream?.closeAllConnections();
  await new Promise((r) => (upstream ? upstream.close(r) : r()));
  await rm(tmp, { recursive: true, force: true });
});

test('static index and hashed asset carry their cache headers; info hides credentials', async () => {
  const index = await request(studio.port, { path: '/' });
  assert.equal(index.status, 200);
  assert.match(index.headers['content-type'], /^text\/html/);
  assert.equal(index.headers['cache-control'], 'no-cache');
  assert.match(index.body, /Zonos3 Studio/);

  const asset = await request(studio.port, { path: '/assets/index-abc123.js' });
  assert.equal(asset.status, 200);
  assert.match(asset.headers['content-type'], /^text\/javascript/);
  assert.equal(asset.headers['cache-control'], 'public, max-age=31536000, immutable');

  const head = await request(studio.port, { path: '/assets/index-abc123.js', method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers['content-length'], '15');
  assert.equal(head.body, '');

  assert.equal((await request(studio.port, { path: '/', method: 'POST' })).status, 405);
  assert.equal((await request(studio.port, { path: '/missing.js' })).status, 404);

  const info = JSON.parse((await request(deadStudio.port, { path: '/_studio/info' })).body);
  assert.equal(info.upstream, `http://127.0.0.1:${deadPort}`);
  assert.equal(typeof info.version, 'string');
  assert.match(studio.output(), /^\S+Z GET \/ 200 \d+ms$/m);
});

test('path traversal outside dist is refused with 404', async () => {
  for (const p of ['/../server.mjs', '/../secret.txt', '/%2e%2e/secret.txt', '/assets/..%2f..%2fsecret.txt']) {
    const res = await request(studio.port, { path: p });
    assert.equal(res.status, 404, p);
    assert.doesNotMatch(res.body, /outside dist/);
  }
});

test('proxy streams the response: the first chunk arrives before the upstream sends its last', async () => {
  const firstAt = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: studio.port, path: '/v1/stream', agent: false }, (res) => {
      let first = null;
      let body = '';
      res.on('data', (c) => {
        first ??= performance.now();
        body += c;
      });
      res.on('end', () => {
        assert.equal(body, 'data: 0\n\ndata: 1\n\ndata: 2\n\n');
        resolve(first);
      });
    });
    req.on('error', reject);
    req.end();
  });
  assert.ok(seen.lastChunkSentAt > 0);
  assert.ok(firstAt < seen.lastChunkSentAt, 'first chunk arrived only after the upstream finished');
});

test('proxy injects the API key, rewrites user-agent and host, and drops hop-by-hop headers', async () => {
  const upPort = upstream.address().port;
  const res = await request(
    studio.port,
    {
      path: '/v1/echo?x=1',
      method: 'POST',
      headers: {
        authorization: 'Bearer from-browser',
        'user-agent': 'curl/8',
        'content-type': 'application/json',
        connection: 'keep-alive, x-private',
        'x-private': 'drop me',
        'proxy-authorization': 'Basic abc',
        te: 'trailers',
      },
    },
    '{"a":1}',
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers['x-upstream'], 'yes');
  assert.equal(res.headers['x-hop'], undefined);
  const echo = JSON.parse(res.body);
  assert.equal(echo.url, '/v1/echo?x=1');
  assert.equal(echo.body, '{"a":1}');
  assert.equal(echo.headers.authorization, `Bearer ${KEY}`);
  assert.match(echo.headers['user-agent'], /^zonos3-studio\//);
  assert.equal(echo.headers.host, `127.0.0.1:${upPort}`);
  assert.equal(echo.headers['x-forwarded-proto'], 'http');
  assert.match(echo.headers['x-forwarded-for'], /127\.0\.0\.1/);
  for (const h of ['x-private', 'proxy-authorization', 'te']) assert.equal(echo.headers[h], undefined, h);

  const health = await request(studio.port, { path: '/health' });
  assert.equal(health.status, 200);
  assert.equal(health.body, '{"status":"ok"}');
});

test('client abort closes the upstream request', async () => {
  await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: studio.port, path: '/v1/hang', agent: false }, (res) => {
      res.once('data', () => {
        req.destroy();
        resolve();
      });
    });
    req.on('error', () => {});
    req.on('close', resolve);
    setTimeout(() => reject(new Error('no first chunk')), 2000);
    req.end();
  });
  const closed = await Promise.race([seen.abortClosed, sleep(2000).then(() => false)]);
  assert.equal(closed, true);
});

test('unreachable upstream answers 502 upstream_unreachable', async () => {
  const res = await request(deadStudio.port, { path: '/v1/models' });
  assert.equal(res.status, 502);
  const body = JSON.parse(res.body);
  assert.equal(body.error.code, 'upstream_unreachable');
  assert.equal(body.error.type, 'server_error');
  assert.match(body.error.message, /^upstream unreachable: ECONNREFUSED/);
});

test('WebSocket upgrade to /v1/audio/speech/stream is tunnelled both ways', async () => {
  const { res, socket } = await new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port: studio.port,
      path: '/v1/audio/speech/stream',
      agent: false,
      headers: {
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
        'sec-websocket-version': '13',
      },
    });
    req.on('upgrade', (res, socket) => resolve({ res, socket }));
    req.on('response', (res) => reject(new Error(`no upgrade: ${res.statusCode}`)));
    req.on('error', reject);
    req.end();
  });
  assert.equal(res.statusCode, 101);
  assert.equal(res.headers['x-up'], '1');
  assert.equal(seen.upgradeHeaders.authorization, `Bearer ${KEY}`);
  assert.equal(seen.upgradeHeaders.upgrade, 'websocket');
  assert.equal(seen.upgradeHeaders['sec-websocket-key'], 'dGhlIHNhbXBsZSBub25jZQ==');
  socket.write('raw-bytes-123');
  let echoed = '';
  for await (const chunk of socket) {
    echoed += chunk;
    if (echoed.length >= 13) break;
  }
  assert.equal(echoed, 'raw-bytes-123');
  socket.destroy();
});

test('upgrade on any other path is answered 404', async () => {
  const status = await new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port: studio.port,
      path: '/v1/other',
      agent: false,
      headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-key': 'x', 'sec-websocket-version': '13' },
    });
    req.on('upgrade', () => reject(new Error('upgraded')));
    req.on('response', (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(status, 404);
});
