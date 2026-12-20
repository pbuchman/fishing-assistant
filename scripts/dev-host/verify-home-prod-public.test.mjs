import assert from 'node:assert/strict';
import { test } from 'node:test';
import { verifyHomeProdPublic } from './verify-home-prod-public.mjs';

const sha = 'a'.repeat(40);
const origin = 'https://fishing-assistant.online';

/** @param {string} path */
function responseFor(path) {
  if (path === '/version.json') {
    return Response.json({ repository: 'pbuchman/fishing-assistant', sha });
  }
  if (path.endsWith('/health')) return Response.json({ data: { status: 'ok' } });
  if (path === '/alerts/grafana') return new Response(null, { status: 404 });
  if (path === '/api/users/me') {
    return Response.json({}, { status: 401 });
  }
  return new Response('ok');
}

test('direct production edge, application checks, deployed SHA and anonymous denials pass', async () => {
  /** @type {Array<[string, string]>} */
  const calls = [];
  await verifyHomeProdPublic(sha, async (url, init) => {
    const path = new URL(url).pathname;
    assert.ok(url.startsWith(origin + '/'));
    assert.equal(init.redirect, 'manual');
    calls.push([path, init.method ?? 'GET']);
    return responseFor(path);
  });
  assert.equal(calls.length, 8);
  assert.deepEqual(calls.at(-1), ['/alerts/grafana', 'POST']);
});

test('rejects redirects, stale version, unhealthy responses and open alert delivery paths', async () => {
  /** @type {Array<[string, Response]>} */
  const failures = [
    ['/', new Response(null, { status: 302 })],
    [
      '/version.json',
      Response.json({ repository: 'pbuchman/fishing-assistant', sha: 'b'.repeat(40) }),
    ],
    ['/api/users/health', Response.json({ data: { status: 'degraded' } })],
    ['/alerts/grafana', new Response(null, { status: 202 })],
  ];
  for (const [failurePath, response] of failures) {
    await assert.rejects(
      verifyHomeProdPublic(sha, async (url) => {
        const path = new URL(url).pathname;
        return path === failurePath ? response : responseFor(path);
      })
    );
  }
  await assert.rejects(
    verifyHomeProdPublic('main', async () => {
      assert.fail('must validate the full SHA before probing');
    }),
    /40-character/
  );
});
