import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { renderHomeProdCaddy } from './render-home-prod-caddy.mjs';

test('apex and legacy alias share only the existing Fishing Assistant routes', () => {
  const routes = readFileSync(
    new URL('./caddy/fishing-assistant.Caddyfile', import.meta.url),
    'utf8'
  );
  assert.equal(
    renderHomeProdCaddy(),
    'http://fishing-assistant.online, http://dev.fishing-assistant.online {\n' +
      routes
        .trimEnd()
        .split('\n')
        .map((line) => (line ? `    ${line}` : ''))
        .join('\n') +
      '\n}\n'
  );
  assert.match(routes, /handle \/alerts\/grafana \{\n\s+reverse_proxy 127\.0\.0\.1:9002\b/);
  assert.match(routes, /handle \/webhook \{\n\s+reverse_proxy localhost:9001\b/);
  assert.match(routes, /handle \/api\/\*\/internal\/\* \{\n\s+respond "not found" 404\b/);
});
