#!/usr/bin/env node
// Fake Zonos3 inference server for tests: the routes and event shapes the studio uses (see zonos3/server/app.py
// and speech_ws.py), with deterministic sine audio and canned text. Zero dependencies.
//   node test/fake-upstream.mjs --port N    (prints `listening <port>` first; --port 0 picks a free port)
// GET /__fake/requests → recorded request bodies; POST /__fake/reset [{"voices": [...]}] → fresh state.
import { createHash, randomUUID } from 'node:crypto';
import http from 'node:http';
import { parseArgs } from 'node:util';

const MODEL = 'zyphra/ZONOS3-Small';
const RATE = 44100;
const CHUNK_S = 0.1;
const AUDIO_TICK_MS = 20;
const TEXT_TICK_MS = 10;
const DEFAULT_TRANSCRIPT = '[speaker:1]Hello there, how are you? [speaker:2]I am fine, thank you.';
const TAG_RE = /\[(?:backchannel:)?speaker[: ]\d{1,2}\]|\[pause:\d+(?:\.\d+)?s?\]/g;
const SPEAKER_RE = /\[(?:backchannel:)?speaker[: ]\d{1,2}\]/g;
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

const state = { voices: new Map(), requests: [], lastSpeech: null };

function reset(voiceNames = []) {
  state.voices.clear();
  state.requests.length = 0;
  state.lastSpeech = null;
  const now = Math.floor(Date.now() / 1000);
  for (const name of voiceNames) {
    state.voices.set(name, { name, created_at: now, duration_s: 20, ref_text: 'Hello there. This is a starter voice.' });
  }
}

// ------------------------------------------------------------------ helpers

const clean = (text) => text.replace(TAG_RE, ' ').replace(/\s+/g, ' ').trim();

function errorBody(message, { param = null, code = null, type = 'invalid_request_error' } = {}) {
  return { error: { message, type, param, code } };
}

class HttpError extends Error {
  constructor(status, message, opts) {
    super(message);
    this.status = status;
    this.body = errorBody(message, opts);
  }
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
}

async function readJson(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch (e) {
    throw new HttpError(400, `invalid JSON: ${e.message}`);
  }
}

/** Multipart form → {fields: string values, files: {name: Uint8Array}, recorded: fields + file summaries}. */
async function readForm(req) {
  const buf = await readBody(req);
  const form = await new Request(`http://fake${req.url}`, {
    method: 'POST',
    headers: { 'content-type': req.headers['content-type'] ?? '' },
    body: buf,
  }).formData();
  const fields = {}, files = {}, recorded = {};
  for (const [name, value] of form) {
    if (typeof value === 'string') {
      fields[name] = value;
      recorded[name] = value;
    } else {
      files[name] = new Uint8Array(await value.arrayBuffer());
      recorded[name] = { filename: value.name, type: value.type, size: value.size };
    }
  }
  return { fields, files, recorded };
}

const truthy = (v) => v === true || v === 'true';

function record(route, method, body) {
  state.requests.push({ route, method, body, at: Date.now() });
}

/** WAV duration from a RIFF header, or null. */
function wavSeconds(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 44 || String.fromCharCode(...bytes.subarray(0, 4)) !== 'RIFF') return null;
  let off = 12, rate = 0, block = 0;
  while (off + 8 <= bytes.length) {
    const id = String.fromCharCode(...bytes.subarray(off, off + 4));
    const size = dv.getUint32(off + 4, true);
    if (id === 'fmt ') {
      rate = dv.getUint32(off + 12, true);
      block = dv.getUint16(off + 20, true);
    } else if (id === 'data' && rate && block) {
      return Math.min(size, bytes.length - off - 8) / block / rate;
    }
    off += 8 + size + (size & 1);
  }
  return null;
}

/** Sine PCM s16le: 220·(1 + seed%5/10) Hz, amplitude 0.2, in chunks of CHUNK_S seconds. */
function* sineChunks(seconds, seed, rate) {
  const freq = 220 * (1 + (Math.abs(Math.trunc(Number(seed) || 0)) % 5) / 10);
  const total = Math.max(1, Math.round(seconds * rate));
  const per = Math.round(CHUNK_S * rate);
  for (let start = 0; start < total; start += per) {
    const n = Math.min(per, total - start);
    const buf = Buffer.alloc(n * 2);
    for (let i = 0; i < n; i++) {
      buf.writeInt16LE(Math.round(0.2 * 32767 * Math.sin((2 * Math.PI * freq * (start + i)) / rate)), i * 2);
    }
    yield buf;
  }
}

function wavFile(pcm, rate) {
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + pcm.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

const sse = (obj) => `data: ${JSON.stringify(obj)}\n\n`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Paces `items` out to a streaming response; stops early when the client goes away. */
async function stream(res, contentType, items, tickMs) {
  res.writeHead(200, { 'content-type': contentType, 'cache-control': 'no-cache' });
  let gone = false;
  res.on('close', () => (gone = true));
  for (const item of items) {
    if (gone) return;
    res.write(item);
    await sleep(tickMs);
  }
  if (!gone) res.end();
}

function usage(input, output) {
  return { input_tokens: input, output_tokens: output, total_tokens: input + output };
}

async function audioResponse(res, { seconds, seed, format = 'mp3', streaming = true, streamFormat = 'audio', rate }) {
  const sr = Number(rate) || RATE;
  const chunks = [...sineChunks(seconds, seed, sr)];
  const frames = Math.round(seconds * 15);
  if (streaming && streamFormat === 'sse') {
    const events = chunks.map((c) => sse({ type: 'speech.audio.delta', audio: c.toString('base64') }));
    events.push(sse({ type: 'speech.audio.done', usage: usage(10, frames), finish_reason: 'stop' }));
    return stream(res, 'text/event-stream', events, AUDIO_TICK_MS);
  }
  const pcm = Buffer.concat(chunks);
  const body = format === 'wav' ? wavFile(pcm, sr) : pcm;
  res.writeHead(200, {
    'content-type': format === 'wav' ? 'audio/wav' : 'audio/pcm',
    'content-length': body.length,
    'x-sample-rate': String(sr),
  });
  res.end(body);
}

function checkVoices(body) {
  const { voice, ref_audio, references } = body;
  if (voice && voice !== 'default') {
    if (ref_audio) throw new HttpError(400, "give either a registered 'voice' or 'ref_audio', not both", { param: 'ref_audio' });
    if (!state.voices.has(voice)) throw new HttpError(400, `voice '${voice}' is not registered`, { param: 'voice' });
  }
  (references ?? []).forEach((ref, i) => {
    if (ref.voice != null && !state.voices.has(ref.voice)) {
      throw new HttpError(400, `voice '${ref.voice}' is not registered`, { param: `references.${i}.voice` });
    }
  });
}

function transcriptText(speakerLabels) {
  const text = state.lastSpeech == null ? DEFAULT_TRANSCRIPT : `[speaker:1]${clean(state.lastSpeech)}`;
  return speakerLabels ? text : text.replace(SPEAKER_RE, ' ').replace(/\s+/g, ' ').trim();
}

const words = (text) => text.match(/\s*\S+\s*/g) ?? [];

function lastText(messages) {
  const content = messages?.at(-1)?.content;
  if (typeof content === 'string') return content;
  const parts = Array.isArray(content) ? content.filter((p) => p?.type === 'text') : [];
  return parts.at(-1)?.text ?? 'audio';
}

function chatText(body) {
  return body.task === 'caption' ? 'Rain falling on a tin roof.' : `You said: ${lastText(body.messages)}`;
}

function completionText(prompt, maxTokens) {
  const m = /Transcript of a conversation between (.+?) about /.exec(prompt);
  if (!m) return ' and the story went on.';
  const names = m[1].split(/, | and /).map((s) => s.trim()).filter(Boolean);
  if (names.length < 2) names.push('B');
  const lines = ['Hello there.', 'Hi {prev}.', 'How are you?', 'Very well, thank you.', 'What shall we talk about?', 'Let us begin.'];
  const count = Math.max(1, Math.min(40, Math.ceil((maxTokens ?? 400) / 5)));
  let out = ` ${lines[0]}\n`;
  for (let i = 1; i < count; i++) {
    const name = names[i % names.length];
    const prev = names[(i - 1) % names.length];
    out += `${name}: ${lines[i % lines.length].replace('{prev}', prev)}\n`;
  }
  return out;
}

// ------------------------------------------------------------------ HTTP routes

async function handle(req, res) {
  const url = new URL(req.url ?? '/', 'http://fake');
  const route = url.pathname;
  const method = req.method;

  if (route === '/health' && method === 'GET') return sendJson(res, 200, { status: 'ok' });
  if (route === '/v1/models' && method === 'GET') {
    return sendJson(res, 200, { object: 'list', data: [{ id: MODEL, object: 'model', created: 0, owned_by: 'zyphra' }] });
  }
  if (route === '/__fake/requests' && method === 'GET') return sendJson(res, 200, state.requests);
  if (route === '/__fake/reset' && method === 'POST') {
    const body = await readJson(req);
    reset(Array.isArray(body.voices) ? body.voices.map(String) : []);
    return sendJson(res, 200, { ok: true });
  }

  if (route === '/v1/audio/voices' && method === 'GET') {
    const names = [...state.voices.keys()].sort();
    return sendJson(res, 200, { voices: ['default', ...names], uploaded_voices: names.map((n) => state.voices.get(n)) });
  }
  if (route === '/v1/audio/voices' && method === 'POST') {
    const { fields, files, recorded } = await readForm(req);
    record(route, method, recorded);
    const name = fields.name ?? '';
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) throw new HttpError(400, 'invalid voice name', { param: 'name' });
    if (name === 'default') throw new HttpError(400, "'default' is reserved", { param: 'name' });
    if (fields.consent !== 'yes') throw new HttpError(400, 'consent must be "yes"', { param: 'consent' });
    if (!files.audio_sample) throw new HttpError(400, 'audio_sample is required', { param: 'audio_sample' });
    if (state.voices.has(name)) throw new HttpError(409, `voice '${name}' already exists`, { param: 'name', code: 'voice_exists' });
    const entry = {
      name,
      created_at: Math.floor(Date.now() / 1000),
      duration_s: Math.round((wavSeconds(files.audio_sample) ?? 5) * 1000) / 1000,
      ref_text: fields.ref_text ?? '',
    };
    state.voices.set(name, entry);
    return sendJson(res, 200, { name, created_at: entry.created_at, duration_s: entry.duration_s });
  }
  const del = /^\/v1\/audio\/voices\/([^/]+)$/.exec(route);
  if (del && method === 'DELETE') {
    const name = decodeURIComponent(del[1]);
    record(route, method, { name });
    if (!state.voices.delete(name)) throw new HttpError(404, `voice '${name}' not found`, { param: 'name', code: 'voice_not_found' });
    return sendJson(res, 200, { name, deleted: true });
  }

  if (method !== 'POST') throw new HttpError(404, `no route ${method} ${route}`, { code: 'not_found' });

  switch (route) {
    case '/v1/audio/speech': {
      const body = await readJson(req);
      record(route, method, body);
      if (typeof body.input !== 'string' || !body.input) throw new HttpError(400, 'input is required', { param: 'input' });
      checkVoices(body);
      state.lastSpeech = body.input;
      const seconds = Math.min(8, Math.max(0.5, 0.06 * body.input.length));
      return audioResponse(res, {
        seconds, seed: body.seed, format: body.response_format, streaming: body.stream ?? true,
        streamFormat: body.stream_format, rate: body.sample_rate,
      });
    }
    case '/v1/audio/generations': {
      const body = await readJson(req);
      record(route, method, body);
      // Like the model: a prompt that states its length ("Duration: N s.") ends there, else it runs to max_seconds.
      const stated = /\nDuration: (\d+(?:\.\d+)?) s\.$/.exec(body.prompt ?? '');
      const cap = body.max_seconds ?? (body.max_new_tokens ? body.max_new_tokens / 15 : 4);
      const seconds = stated ? Math.min(Number(stated[1]), cap) : cap;
      return audioResponse(res, {
        seconds, seed: body.seed, format: body.response_format, streaming: body.stream ?? true,
        streamFormat: body.stream_format, rate: body.sample_rate,
      });
    }
    case '/v1/audio/continuations': {
      const { fields, files, recorded } = await readForm(req);
      record(route, method, recorded);
      if (!files.file) throw new HttpError(400, 'file is required', { param: 'file' });
      const seconds = fields.max_seconds ? Number(fields.max_seconds)
        : fields.max_new_tokens ? Number(fields.max_new_tokens) / 15 : 4;
      return audioResponse(res, {
        seconds, seed: fields.seed, format: fields.response_format, streaming: fields.stream == null || truthy(fields.stream),
        streamFormat: fields.stream_format, rate: fields.sample_rate,
      });
    }
    case '/v1/audio/transcriptions':
    case '/v1/audio/translations': {
      const { fields, files, recorded } = await readForm(req);
      record(route, method, recorded);
      if (!files.file) throw new HttpError(400, 'file is required', { param: 'file' });
      let text;
      if (route.endsWith('translations')) {
        if (!fields.language) throw new HttpError(400, 'language is required', { param: 'language' });
        text = `(${fields.language}) ${clean(transcriptText(true))}`;
      } else {
        text = transcriptText(truthy(fields.speaker_labels));
      }
      const u = { type: 'tokens', ...usage(10, words(text).length) };
      if (route.endsWith('transcriptions') && truthy(fields.stream)) {
        const events = words(text).map((delta) => sse({ type: 'transcript.text.delta', delta }));
        events.push(sse({ type: 'transcript.text.done', text, usage: u }));
        return stream(res, 'text/event-stream', events, TEXT_TICK_MS);
      }
      if (fields.response_format === 'text') {
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        return res.end(text);
      }
      return sendJson(res, 200, { text, usage: u });
    }
    case '/v1/chat/completions':
    case '/v1/completions': {
      const body = await readJson(req);
      record(route, method, body);
      const chat = route === '/v1/chat/completions';
      if (chat && (!Array.isArray(body.messages) || !body.messages.length)) {
        throw new HttpError(400, 'messages is required', { param: 'messages' });
      }
      if (!chat && typeof body.prompt !== 'string') throw new HttpError(400, 'prompt is required', { param: 'prompt' });
      const text = chat ? chatText(body) : completionText(body.prompt, body.max_tokens);
      const id = `${chat ? 'chatcmpl' : 'cmpl'}-${randomUUID().replaceAll('-', '')}`;
      const created = Math.floor(Date.now() / 1000);
      const obj = chat ? 'chat.completion' : 'text_completion';
      const n = words(text).length;
      const u = { prompt_tokens: 10, completion_tokens: n, total_tokens: 10 + n };
      if (!body.stream) {
        const choice = chat
          ? { index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }
          : { index: 0, text, logprobs: null, finish_reason: 'stop' };
        return sendJson(res, 200, { id, object: obj, created, model: MODEL, choices: [choice], usage: u });
      }
      const chunk = (choices, extra = {}) =>
        sse({ id, object: chat ? `${obj}.chunk` : obj, created, model: MODEL, choices, ...extra });
      const piece = (t, finish) => chat
        ? [{ index: 0, delta: t == null ? {} : { content: t }, finish_reason: finish }]
        : [{ index: 0, text: t ?? '', logprobs: null, finish_reason: finish }];
      const events = [];
      if (chat) events.push(chunk([{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }]));
      for (const w of words(text)) events.push(chunk(piece(w, null)));
      events.push(chunk(piece(null, 'stop')));
      if (body.stream_options?.include_usage) events.push(chunk([], { usage: u }));
      events.push('data: [DONE]\n\n');
      return stream(res, 'text/event-stream', events, TEXT_TICK_MS);
    }
    default:
      throw new HttpError(404, `no route ${method} ${route}`, { code: 'not_found' });
  }
}

// ------------------------------------------------------------------ WebSocket (RFC 6455, server side)

function wsFrame(opcode, payload) {
  const len = payload.length;
  let head;
  if (len < 126) {
    head = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    head = Buffer.alloc(4);
    head[0] = 0x80 | opcode;
    head[1] = 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | opcode;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([head, payload]);
}

/** Incremental frame parser: calls onFrame(opcode, payload) for each complete (unmasked) frame. */
function frameReader(onFrame) {
  let buf = Buffer.alloc(0);
  return (data) => {
    buf = Buffer.concat([buf, data]);
    for (;;) {
      if (buf.length < 2) return;
      const fin = (buf[0] & 0x80) !== 0;
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        off = 10;
      }
      const maskOff = off;
      if (masked) off += 4;
      if (buf.length < off + len) return;
      const payload = Buffer.from(buf.subarray(off, off + len));
      if (masked) for (let i = 0; i < len; i++) payload[i] ^= buf[maskOff + (i & 3)];
      buf = buf.subarray(off + len);
      onFrame(opcode, payload, fin);
    }
  };
}

function speechSocket(req, socket, head) {
  const key = req.headers['sec-websocket-key'];
  if (!key || String(req.headers.upgrade).toLowerCase() !== 'websocket') {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    return;
  }
  const accept = createHash('sha1').update(key + WS_GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  socket.setNoDelay(true);

  const sessionId = `speech_ws_${randomUUID().replaceAll('-', '')}`;
  let config = null, text = '', utterance = 0, closed = false, busy = Promise.resolve();
  let fragments = [], fragOpcode = 0;

  const send = (obj) => !closed && socket.write(wsFrame(0x1, Buffer.from(JSON.stringify(obj))));
  const sendError = (message, param = null, code = null) => send({ type: 'error', ...errorBody(message, { param, code }) });
  const close = (code = 1000) => {
    if (closed) return;
    const p = Buffer.alloc(2);
    p.writeUInt16BE(code);
    socket.write(wsFrame(0x8, p));
    closed = true;
    socket.end();
  };

  const configure = (msg) => {
    const fields = msg.session && typeof msg.session === 'object' ? msg.session : { ...msg };
    delete fields.type;
    try {
      checkVoices(fields);
    } catch (e) {
      sendError(e.message, e.body.error.param);
      return false;
    }
    config = fields;
    send({ type: 'session.configured', session_id: sessionId, response_format: fields.response_format ?? 'pcm',
      sample_rate: Number(fields.sample_rate) || RATE });
    return true;
  };

  const speak = async () => {
    const input = text, index = utterance;
    text = '';
    utterance += 1;
    record('/v1/audio/speech/stream', 'WS', { ...config, input });
    if (input) {
      state.lastSpeech = input;
      const sr = Number(config.sample_rate) || RATE;
      const seconds = Math.min(8, Math.max(0.5, 0.06 * input.length));
      send({ type: 'audio.start', utterance_index: index, format: config.response_format ?? 'pcm', sample_rate: sr });
      for (const c of sineChunks(seconds, config.seed, sr)) {
        if (closed) return;
        socket.write(wsFrame(0x2, c));
        await sleep(AUDIO_TICK_MS);
      }
      send({ type: 'audio.done', utterance_index: index, usage: usage(10, Math.round(seconds * 15)), finish_reason: 'stop' });
    }
    send({ type: 'session.done', utterance_index: index });
  };

  const onMessage = (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch (e) {
      return sendError(`invalid JSON: ${e.message}`);
    }
    if (!msg || typeof msg !== 'object') return sendError('messages must be JSON objects');
    if (!config) {
      if (msg.type !== 'session.config') {
        sendError('the first message must be session.config', 'type');
        return close(1008);
      }
      if (!configure(msg)) close(1008);
      return;
    }
    switch (msg.type) {
      case 'session.config':
        return void (busy = busy.then(() => configure(msg)));
      case 'input.text':
        if (typeof msg.text !== 'string') return sendError("input.text needs a string 'text'", 'text');
        text += msg.text;
        return;
      case 'input.done':
        busy = busy.then(speak);
        return;
      case 'session.close':
        return close(1000);
      default:
        return sendError(`unsupported message type ${JSON.stringify(msg.type)}`, 'type');
    }
  };

  const read = frameReader((opcode, payload, fin) => {
    if (closed) return;
    if (opcode === 0x8) return close(payload.length >= 2 ? payload.readUInt16BE(0) : 1000);
    if (opcode === 0x9) return socket.write(wsFrame(0xa, payload));
    if (opcode === 0xa) return;
    if (opcode !== 0x0) {
      fragOpcode = opcode;
      fragments = [];
    }
    fragments.push(payload);
    if (!fin) return;
    const data = Buffer.concat(fragments);
    fragments = [];
    if (fragOpcode === 0x2) {
      sendError('binary frames are not accepted; send JSON text frames');
      return;
    }
    onMessage(data.toString('utf8'));
  });
  socket.on('data', read);
  socket.on('error', () => socket.destroy());
  socket.on('close', () => (closed = true));
  if (head.length) read(head);
}

// ------------------------------------------------------------------ server

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    if (res.headersSent) return res.destroy();
    if (err instanceof HttpError) return sendJson(res, err.status, err.body);
    sendJson(res, 500, errorBody(String(err?.message ?? err), { type: 'server_error' }));
  });
});

const upgraded = new Set();
server.on('upgrade', (req, socket, head) => {
  upgraded.add(socket);
  socket.on('close', () => upgraded.delete(socket));
  socket.on('error', () => socket.destroy());
  if ((req.url ?? '').split('?')[0] !== '/v1/audio/speech/stream') {
    socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
    return;
  }
  speechSocket(req, socket, head);
});

const { values } = parseArgs({
  options: { port: { type: 'string', default: '8901' }, host: { type: 'string', default: '127.0.0.1' } },
});
reset();
server.listen(Number(values.port), values.host, () => {
  console.log(`listening ${server.address().port}`);
});
const stop = () => {
  server.close(() => process.exit(0));
  server.closeAllConnections();
  for (const s of upgraded) s.destroy();
};
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
