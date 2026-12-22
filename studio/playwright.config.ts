/**
 * End-to-end tests: the built studio (server.mjs serving `E2E_DIST`, default dist/) in front of the fake upstream
 * (test/fake-upstream.mjs), or in front of a real server when E2E_UPSTREAM is set (project `real`).
 *
 * Env: E2E_PORT (studio, default 8902), E2E_FAKE_PORT (fake upstream, default 8901), E2E_DIST (default dist),
 * E2E_UPSTREAM (real server URL). Run `pnpm build` first (or build into E2E_DIST).
 */
import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const port = Number(process.env.E2E_PORT ?? 8902);
const fakePort = Number(process.env.E2E_FAKE_PORT ?? 8901);
const dist = process.env.E2E_DIST ?? 'dist';
const real = process.env.E2E_UPSTREAM;
const wav = `${here}test/fixtures/hello.wav`;

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  testDir: 'e2e',
  outputDir: process.env.E2E_OUTPUT ?? 'test-results',
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: 'retain-on-failure',
    launchOptions: {
      args: [
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        `--use-file-for-fake-audio-capture=${wav}`,
        '--autoplay-policy=no-user-gesture-required',
      ],
    },
  },
  webServer: real
    ? [{ command: `node server.mjs --upstream ${real} --port ${port} --dist ${dist}`, port, reuseExistingServer: false }]
    : [
        { command: `node test/fake-upstream.mjs --port ${fakePort}`, port: fakePort, reuseExistingServer: false },
        { command: `node server.mjs --upstream http://127.0.0.1:${fakePort} --port ${port} --dist ${dist}`, port, reuseExistingServer: false },
      ],
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
      testIgnore: [/phone\.spec/, /real\.spec/],
    },
    { name: 'phone', use: { ...devices['Pixel 7'] }, testMatch: [/boot\.spec/, /speak\.spec/, /phone\.spec/] },
    ...(real ? [{ name: 'real', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } }, testMatch: /real\.spec/ }] : []),
  ],
});
