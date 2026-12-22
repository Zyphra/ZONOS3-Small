import { copyFileSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defaultClientConditions, defineConfig, type Plugin } from 'vite';

const require = createRequire(import.meta.url);
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

/** The Silero VAD worklet + model and the onnxruntime-web wasm runtime, served under /vad/. */
function vadFiles(): string[] {
  // Both packages restrict deep imports through "exports"; their entry points live in dist/.
  const vadDist = dirname(require.resolve('@ricky0123/vad-web'));
  const ortDist = dirname(require.resolve('onnxruntime-web'));
  // vad-web imports `onnxruntime-web/wasm`, which loads only the plain SIMD-threaded runtime; the jsep/jspi/asyncify
  // variants (~75 MB) are never fetched.
  const ort = readdirSync(ortDist)
    .filter((f) => /^ort-wasm-simd-threaded\.(wasm|mjs)$/.test(f))
    .map((f) => join(ortDist, f));
  return [join(vadDist, 'vad.worklet.bundle.min.js'), join(vadDist, 'silero_vad_v5.onnx'), ...ort];
}

const MIME: Record<string, string> = { '.wasm': 'application/wasm', '.mjs': 'text/javascript', '.js': 'text/javascript', '.onnx': 'application/octet-stream' };

function vadAssets(): Plugin {
  let outDir = 'dist';
  return {
    name: 'zonos3-vad-assets',
    configResolved(c) {
      outDir = c.build.outDir;
    },
    configureServer(server) {
      const files = new Map(vadFiles().map((f) => [basename(f), f]));
      server.middlewares.use('/vad/', (req, res, next) => {
        const name = (req.url ?? '').split('?')[0].replace(/^\//, '');
        const file = files.get(name);
        if (!file) return next();
        const ext = name.slice(name.lastIndexOf('.'));
        res.setHeader('content-type', MIME[ext] ?? 'application/octet-stream');
        res.end(readFileSync(file));
      });
    },
    writeBundle() {
      const dir = join(outDir, 'vad');
      mkdirSync(dir, { recursive: true });
      for (const f of vadFiles()) copyFileSync(f, join(dir, basename(f)));
    },
  };
}

function studioInfo(): Plugin {
  return {
    name: 'zonos3-studio-info',
    configureServer(server) {
      server.middlewares.use('/_studio/info', (_req, res) => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ upstream: process.env.ZONOS3_UPSTREAM ?? null, version: pkg.version }));
      });
    },
  };
}

const target = process.env.ZONOS3_UPSTREAM;
const key = process.env.ZONOS3_API_KEY;

export default defineConfig({
  plugins: [svelte(), vadAssets(), studioInfo()],
  // onnxruntime-web/wasm without the condition resolves to a bundle that makes Vite emit a second 15 MB copy of the
  // wasm runtime; with it, ORT loads ort-wasm-simd-threaded.{mjs,wasm} from /vad/ (vad.ts sets the path).
  resolve: { conditions: ['onnxruntime-web-use-extern-wasm', ...defaultClientConditions] },
  server: {
    proxy: target
      ? {
          '/v1': { target, changeOrigin: true, ws: true, headers: key ? { authorization: `Bearer ${key}` } : {} },
          '/health': { target, changeOrigin: true },
        }
      : undefined,
  },
  build: { outDir: 'dist', emptyOutDir: true, target: 'es2022' },
});

