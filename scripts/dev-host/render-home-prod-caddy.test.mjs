import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { renderHomeProdCaddy } from './render-home-prod-caddy.mjs';

test('only the apex serves the app and rejects retired alerts', () => {
  const routes = readFileSync(
    new URL('./caddy/fishing-assistant.Caddyfile', import.meta.url),
    'utf8'
  );
  assert.equal(
    renderHomeProdCaddy(),
    'http://fishing-assistant.online {\n' +
      routes
        .trimEnd()
        .split('\n')
        .map((line) => (line ? `    ${line}` : ''))
        .join('\n') +
      '\n}\n'
  );
  assert.doesNotMatch(renderHomeProdCaddy(), /9002|dev\.fishing-assistant/);
  assert.match(routes, /handle \/alerts\/\* \{\n\s+respond "not found" 404\b/);
  assert.match(routes, /handle \/webhook \{\n\s+reverse_proxy localhost:9001\b/);
  assert.match(routes, /handle \/api\/\*\/internal\/\* \{\n\s+respond "not found" 404\b/);
});
