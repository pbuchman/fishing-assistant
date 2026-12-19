#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { homeProdOrigin } from '../dev-host/verify-home-prod-public.mjs';

/** @param {string | undefined} asset */
export function renderHomeProdMonitoring(asset) {
  const source =
    asset === 'manifest'
      ? 'home-prod-monitoring.json'
      : asset === 'app-probe'
        ? 'fa-prod-app-probe.k6.js'
        : undefined;
  if (source === undefined) throw new Error('Expected manifest or app-probe');
  return readFileSync(new URL(`./grafana/${source}`, import.meta.url), 'utf8').replaceAll(
    '${FA_PUBLIC_ORIGIN}',
    homeProdOrigin
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.stdout.write(renderHomeProdMonitoring(process.argv[2]));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
