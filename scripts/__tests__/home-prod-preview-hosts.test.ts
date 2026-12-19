import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { preview, type PreviewServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

describe('the Home Dev Vite preview origin', () => {
  let fixture: string | undefined;
  let server: PreviewServer | undefined;
  let port: number;

  beforeAll(async () => {
    fixture = await mkdtemp(join(tmpdir(), 'fa-preview-hosts-'));
    await writeFile(join(fixture, 'index.html'), '<!doctype html><title>FA test shell</title>');
    const webRoot = fileURLToPath(new URL('../../apps/web/', import.meta.url));
    server = await preview({
      root: webRoot,
      configFile: join(webRoot, 'vite.config.ts'),
      build: { outDir: fixture },
      preview: { host: '127.0.0.1', port: 0, strictPort: true },
      logLevel: 'silent',
    });
    const address = server.httpServer.address();
    if (address === null || typeof address === 'string') {
      throw new Error('Vite preview did not open a loopback TCP listener');
    }
    port = address.port;
  });

  afterAll(async () => {
    try {
      await server?.close();
    } finally {
      if (fixture !== undefined) await rm(fixture, { recursive: true, force: true });
    }
  });

  it.each([
    ['fishing-assistant.online', 200],
    ['dev.fishing-assistant.online', 200],
    ['other.fishing-assistant.online', 403],
    ['other.example.invalid', 403],
  ])('serves the correct status for Host %s', async (host, status) => {
    const actual = await new Promise<number | undefined>((resolve, reject) => {
      const probe = request(
        { hostname: '127.0.0.1', port, path: '/', headers: { Host: host }, timeout: 2000 },
        (response) => {
          response.resume();
          resolve(response.statusCode);
        }
      );
      probe.on('timeout', () => probe.destroy(new Error('Preview request timed out')));
      probe.on('error', reject);
      probe.end();
    });
    expect(actual).toBe(status);
  });
});
