#!/usr/bin/env node
// Zonos3 Studio UI server: serves the built app from dist/ and reverse-proxies /health, /v1/* (HTTP) and
// /v1/audio/speech/stream (WebSocket) to the inference server, adding the API key itself. Zero dependencies.
import { createReadStream, readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const USAGE = `usage: node server.mjs --upstream <url> [--host 127.0.0.1] [--port 8080]
                      [--api-key-file <path>] [--dist <dir>]
  --upstream          inference server base URL (or env ZONOS3_UPSTREAM)
  --api-key-file      file whose first non-empty, non-# line is the API key (or env ZONOS3_API_KEY)`;

const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer',
  'transfer-encoding', 'upgrade',
]);
const WS_PATH = '/v1/audio/speech/stream';
const CONNECT_TIMEOUT_MS = 10_000;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
};

const version = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;

function fail(message) {
  console.error(`${message}\n${USAGE}`);
  process.exit(2);
}

let args;
try {
  args = parseArgs({
    options: {
      upstream: { type: 'string' },
      host: { type: 'string', default: '127.0.0.1' },
      port: { type: 'string', default: '8080' },
      'api-key-file': { type: 'string' },
      dist: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  }).values;
} catch (e) {
  fail(e.message);
}
if (args.help) {
  console.log(USAGE);
  process.exit(0);
}

const upstreamRaw = args.upstream || process.env.ZONOS3_UPSTREAM;
if (!upstreamRaw) fail('--upstream is required');
let upstream;
try {
  upstream = new URL(upstreamRaw);
} catch {
  fail(`invalid --upstream URL: ${upstreamRaw}`);
}
if (upstream.protocol !== 'http:' && upstream.protocol !== 'https:') fail('--upstream must be http(s)');
const port = Number(args.port);
if (!Number.isInteger(port) || port < 0 || port > 65535) fail(`invalid --port: ${args.port}`);

function readSecret(file, option) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    fail(`cannot read ${option}: ${e.code ?? e.message}`);
  }
  const line = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith('#'));
  if (!line) fail(`${option} ${file} holds no key`);
  return line;
}
const apiKey = args['api-key-file']
  ? readSecret(args['api-key-file'], '--api-key-file')
  : process.env.ZONOS3_API_KEY || null;

const dist = path.resolve(args.dist ?? fileURLToPath(new URL('./dist/', import.meta.url)));
const client = upstream.protocol === 'https:' ? https : http;
const basePath = upstream.pathname.replace(/\/+$/, '');
const publicUpstream = (() => {
  const u = new URL(upstream.href);
  u.username = '';
  u.password = '';
  return u.href.replace(/\/+$/, '');
})();
const info = JSON.stringify({ upstream: publicUpstream, version });

function log(method, pathname, status, t0) {
  console.log(`${new Date().toISOString()} ${method} ${pathname} ${status} ${Math.round(performance.now() - t0)}ms`);
}

/** Request headers for the upstream: hop-by-hop dropped (except `keep` ones), host/user-agent/auth rewritten. */
function upstreamHeaders(req, keep = new Set()) {
  const listed = new Set(
    String(req.headers.connection ?? '').split(',').map((t) => t.trim().toLowerCase()).filter(Boolean),
  );
  const out = {};
  for (const [name, value] of Object.entries(req.headers)) {
    if (name === 'host' || ((HOP_BY_HOP.has(name) || listed.has(name)) && !keep.has(name))) continue;
    out[name] = value;
  }
  out.host = upstream.host;
  out['user-agent'] = `zonos3-studio/${version}`;
  if (apiKey) out.authorization = `Bearer ${apiKey}`;
  const remote = req.socket.remoteAddress ?? '';
  out['x-forwarded-for'] = req.headers['x-forwarded-for'] ? `${req.headers['x-forwarded-for']}, ${remote}` : remote;
  out['x-forwarded-proto'] = req.headers['x-forwarded-proto'] ?? (req.socket.encrypted ? 'https' : 'http');
  return out;
}

/** Starts an upstream request that is destroyed (`timedOut` set) when the TCP connect takes over 10 s. */
function openUpstream(req, headers) {
  const up = client.request({
    protocol: upstream.protocol,
    hostname: upstream.hostname,
    port: upstream.port || undefined,
    method: req.method,
    path: basePath + req.url,
    headers,
  });
  up.timedOut = false;
  up.on('socket', (socket) => {
    if (!socket.connecting) return;
    const timer = setTimeout(() => {
      up.timedOut = true;
      up.destroy();
    }, CONNECT_TIMEOUT_MS);
    socket.once('connect', () => clearTimeout(timer));
    socket.once('close', () => clearTimeout(timer));
  });
  return up;
}

function sendError(res, status, code, message) {
  if (res.headersSent) return res.destroy();
  const body = JSON.stringify({ error: { message, type: 'server_error', param: null, code } });
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

function proxy(req, res) {
  const up = openUpstream(req, upstreamHeaders(req));
  up.on('response', (upRes) => {
    const listed = new Set(
      String(upRes.headers.connection ?? '').split(',').map((t) => t.trim().toLowerCase()).filter(Boolean),
    );
    const headers = {};
    for (const [name, value] of Object.entries(upRes.headers)) {
      if (!HOP_BY_HOP.has(name) && !listed.has(name)) headers[name] = value;
    }
    res.writeHead(upRes.statusCode ?? 502, upRes.statusMessage, headers);
    upRes.pipe(res);
    upRes.on('error', () => res.destroy());
  });
  up.on('error', (err) => {
    if (up.timedOut) {
      sendError(res, 504, 'upstream_timeout', `upstream did not answer within ${CONNECT_TIMEOUT_MS / 1000} s`);
    } else {
      sendError(res, 502, 'upstream_unreachable', `upstream unreachable: ${err.code ?? err.message}`);
    }
  });
  res.on('close', () => {
    if (!res.writableFinished) up.destroy();
  });
  req.pipe(up);
}

async function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { allow: 'GET, HEAD', 'content-type': 'text/plain' });
    return res.end('Method Not Allowed\n');
  }
  const notFound = () => {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('Not Found\n');
  };
  let rel;
  try {
    rel = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
  } catch {
    return notFound();
  }
  const file = path.resolve(dist, `.${rel}`);
  if (rel.includes('\0') || !file.startsWith(dist + path.sep)) return notFound();
  let st;
  try {
    st = await stat(file);
  } catch {
    return notFound();
  }
  if (!st.isFile()) return notFound();
  res.writeHead(200, {
    'content-type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
    'content-length': st.size,
    'cache-control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  if (req.method === 'HEAD') return res.end();
  createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

const server = http.createServer((req, res) => {
  const t0 = performance.now();
  const pathname = (req.url ?? '/').split('?')[0];
  res.on('close', () => log(req.method, pathname, res.statusCode, t0));
  if (pathname === '/_studio/info') {
    if (req.method !== 'GET') {
      res.writeHead(405, { allow: 'GET', 'content-type': 'text/plain' });
      return res.end('Method Not Allowed\n');
    }
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-cache' });
    return res.end(info);
  }
  if (pathname === '/health' || pathname.startsWith('/v1/')) return proxy(req, res);
  serveStatic(req, res, pathname).catch(() => res.destroy());
});

const tunnels = new Set();

function rawHead(statusLine, rawHeaders) {
  let head = `${statusLine}\r\n`;
  for (let i = 0; i < rawHeaders.length; i += 2) head += `${rawHeaders[i]}: ${rawHeaders[i + 1]}\r\n`;
  return `${head}\r\n`;
}

server.on('upgrade', (req, socket, head) => {
  const t0 = performance.now();
  const pathname = (req.url ?? '/').split('?')[0];
  socket.on('error', () => socket.destroy());
  const finish = (status) => log(req.method, pathname, status, t0);
  if (pathname !== WS_PATH) {
    socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
    return finish(404);
  }
  const keep = new Set(['upgrade', 'connection']);
  const up = openUpstream(req, upstreamHeaders(req, keep));
  up.on('upgrade', (res, upSocket, upHead) => {
    socket.write(rawHead('HTTP/1.1 101 Switching Protocols', res.rawHeaders));
    if (upHead.length) socket.write(upHead);
    if (head.length) upSocket.write(head);
    tunnels.add(socket);
    tunnels.add(upSocket);
    upSocket.on('error', () => upSocket.destroy());
    socket.on('close', () => {
      tunnels.delete(socket);
      upSocket.destroy();
    });
    upSocket.on('close', () => {
      tunnels.delete(upSocket);
      socket.destroy();
    });
    upSocket.pipe(socket);
    socket.pipe(upSocket);
    finish(101);
  });
  up.on('response', (res) => {
    const raw = [];
    for (let i = 0; i < res.rawHeaders.length; i += 2) {
      const name = res.rawHeaders[i].toLowerCase();
      if (name !== 'transfer-encoding' && name !== 'connection') raw.push(res.rawHeaders[i], res.rawHeaders[i + 1]);
    }
    raw.push('Connection', 'close');
    socket.write(rawHead(`HTTP/1.1 ${res.statusCode} ${res.statusMessage}`, raw));
    res.pipe(socket);
    finish(res.statusCode);
  });
  up.on('error', () => {
    socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
    socket.destroy();
    finish(502);
  });
  socket.on('close', () => {
    if (!tunnels.has(socket)) up.destroy();
  });
  up.end();
});

server.listen(port, args.host, () => {
  const addr = server.address();
  console.log(`zonos3-studio ${version} listening on http://${args.host}:${addr.port} → ${publicUpstream}`);
});

function shutdown() {
  server.close(() => process.exit(0));
  server.closeAllConnections();
  for (const s of tunnels) s.destroy();
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
