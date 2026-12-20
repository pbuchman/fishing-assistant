#!/usr/bin/env node
// @ts-check

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Only the apex routes to Home Dev production. */
export function renderHomeProdCaddy() {
  const routes = readFileSync(
    new URL('./caddy/fishing-assistant.Caddyfile', import.meta.url),
    'utf8'
  );
  const indented = routes
    .trimEnd()
    .split('\n')
    .map((line) => (line ? `    ${line}` : ''))
    .join('\n');
  return `http://fishing-assistant.online {\n${indented}\n}\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(renderHomeProdCaddy());
}
