#!/usr/bin/env node
// @ts-check

import { pathToFileURL } from 'node:url';

export const homeProdOrigin = 'https://fishing-assistant.online';
const repository = 'pbuchman/fishing-assistant';
const apiServices = ['chat', 'knowledge', 'llm-usage', 'users'];

/**
 * @param {string} sha
 * @param {(url: string, init: RequestInit) => Promise<Response>} [fetchImpl]
 */
export async function verifyHomeProdPublic(sha, fetchImpl = fetch) {
  if (!/^[0-9a-f]{40}$/u.test(sha)) throw new Error('Expected a 40-character commit SHA');

  /**
   * @param {string} path
   * @param {number} status
   * @param {RequestInit} [init]
   */
  async function check(path, status, init) {
    const response = await fetchImpl(homeProdOrigin + path, {
      ...init,
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    });
    if (response.status !== status) {
      await response.body?.cancel();
      throw new Error(`${path}: expected HTTP ${status}; received ${response.status}`);
    }
    return response;
  }

  await (await check('/', 200)).body?.cancel();
  const version = await (await check('/version.json', 200)).json();
  if (version?.repository !== repository || version?.sha !== sha) {
    throw new Error('/version.json does not identify the expected repository and SHA');
  }
  for (const service of apiServices) {
    const path = `/api/${service}/health`;
    const health = await (await check(path, 200)).json();
    if (health?.data?.status !== 'ok') throw new Error(`${path}: service not healthy`);
  }
  await (await check('/api/users/me', 401)).body?.cancel();
  await (
    await check('/alerts/grafana', 401, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
  ).body?.cancel();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await verifyHomeProdPublic(process.argv[2] ?? '');
    process.stdout.write(`Verified direct Home Dev production for ${process.argv[2]}\n`);
  } catch (error) {
    process.stderr.write(
      `Production verification failed: ${error instanceof Error ? error.message : 'unknown error'}\n`
    );
    process.exitCode = 1;
  }
}
