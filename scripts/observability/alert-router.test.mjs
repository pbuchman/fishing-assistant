import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import {
  chmodSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { createDedupeStore } from './alert-router/dedupe-store.mjs';
import { createGitHubIssuesClient } from './alert-router/github-issues.mjs';
import { redactPayload } from './alert-router/redaction.mjs';
import { createAlertRouterServer } from './alert-router/server.mjs';

/**
 * @typedef {{ status?: string; fingerprint?: string; startsAt?: string; labels?: Record<string, unknown>; annotations?: Record<string, unknown> }} GrafanaPayloadOverrides
 * @typedef {{ receiver: string; status: string; alerts: Array<{ status: string; fingerprint: string; startsAt?: string; labels: Record<string, unknown>; annotations: Record<string, unknown>; generatorURL: string }>; extra?: string }} GrafanaPayload
 * @typedef {{ type: 'issue' | 'comment'; input: Record<string, unknown> }} FakeGithubRequest
 * @typedef {{ requests: FakeGithubRequest[]; createIssue(input: { title: string; body: string; labels?: string[] }): Promise<{ number: number; html_url: string }>; commentOnIssue(input: { issueNumber: number; body: string }): Promise<{ html_url: string }> }} FakeGithubClient
 * @typedef {{ githubClient?: FakeGithubClient; dedupeStore?: ReturnType<typeof createDedupeStore> }} StartRouterOptions
 */

/**
 * @param {GrafanaPayloadOverrides} [overrides]
 * @returns {GrafanaPayload}
 */
function createGrafanaPayload(overrides = {}) {
  const status = overrides.status ?? 'firing';

  return {
    receiver: 'fa-alert-router',
    status,
    alerts: [
      {
        status,
        fingerprint: overrides.fingerprint ?? 'alert-fingerprint-1',
        ...(overrides.startsAt === undefined ? {} : { startsAt: overrides.startsAt }),
        labels: {
          alertname: 'FA Backend Error Logs',
          service: 'chat-service',
          env: 'dev',
          severity: 'warning',
          sha: 'abc123',
          ...(overrides.labels ?? {}),
        },
        annotations: {
          summary: 'backend error logs detected',
          loki_query: '{app="fishing-assistant", service="chat-service"} | json',
          runbook_url:
            'https://github.com/pbuchman/fishing-assistant/blob/main/docs/operations/fa-observability-runbook.md',
          ...(overrides.annotations ?? {}),
        },
        generatorURL: 'https://grafana.example.invalid/alerting/rule/fa-backend-error-logs',
      },
    ],
  };
}

/**
 * @param {FakeGithubRequest[]} requests
 * @param {number} index
 * @returns {FakeGithubRequest}
 */
function requestAt(requests, index) {
  const request = requests[index];
  if (request === undefined) {
    throw new Error(`expected GitHub request at index ${String(index)}`);
  }
  return request;
}

/**
 * @param {FakeGithubRequest} request
 * @param {string} key
 * @returns {string}
 */
function inputString(request, key) {
  const value = request.input[key];
  return typeof value === 'string' ? value : '';
}

/**
 * @returns {FakeGithubClient}
 */
function createFakeGithubClient() {
  /** @type {FakeGithubRequest[]} */
  const requests = [];

  return {
    requests,
    async createIssue(input) {
      requests.push({ type: 'issue', input });
      return {
        number: 100 + requests.filter((request) => request.type === 'issue').length,
        html_url: 'https://github.example.invalid/issues/101',
      };
    },
    async commentOnIssue(input) {
      requests.push({ type: 'comment', input });
      return {
        html_url: `https://github.example.invalid/issues/${input.issueNumber}#comment`,
      };
    },
  };
}

/**
 * @param {StartRouterOptions} [options]
 * @returns {Promise<{ githubClient: FakeGithubClient; url: string; close(): Promise<void> }>}
 */
async function startRouter(options = {}) {
  const githubClient = options.githubClient ?? createFakeGithubClient();
  const server = createAlertRouterServer({
    secret: 'expected-secret',
    repository: 'pbuchman/fishing-assistant',
    grafanaInstanceUrl: 'https://grafana.example.invalid',
    releaseSha: 'release-sha',
    dedupeStore: options.dedupeStore ?? createDedupeStore({ dedupeWindowMs: 60_000 }),
    githubClient,
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.equal(typeof address, 'object');
  assert.notEqual(address, null);
  const port = /** @type {import('node:net').AddressInfo} */ (address).port;

  return {
    githubClient,
    url: `http://127.0.0.1:${port}`,
    async close() {
      server.close();
      await once(server, 'close');
    },
  };
}

/**
 * @param {string} url
 * @param {unknown} payload
 * @param {string | null} [secret]
 * @returns {Promise<Response>}
 */
async function postGrafana(url, payload, secret = 'expected-secret') {
  return fetch(`${url}/alerts/grafana`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(secret === null ? {} : { 'x-fa-alert-secret': secret }),
    },
    body: JSON.stringify(payload),
  });
}

test('GET /health returns JSON', async () => {
  const router = await startRouter();
  try {
    const response = await fetch(`${router.url}/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      ok: true,
      service: 'fa-alert-router',
    });
  } finally {
    await router.close();
  }
});

test('missing or wrong X-FA-Alert-Secret returns 401', async () => {
  const router = await startRouter();
  try {
    assert.equal((await postGrafana(router.url, createGrafanaPayload(), null)).status, 401);
    assert.equal(
      (await postGrafana(router.url, createGrafanaPayload(), 'wrong-secret')).status,
      401
    );
    assert.deepEqual(router.githubClient.requests, []);
  } finally {
    await router.close();
  }
});

test('valid Grafana webhook payload creates one GitHub investigation issue', async () => {
  const router = await startRouter();
  try {
    const response = await postGrafana(router.url, createGrafanaPayload());
    assert.equal(response.status, 202);
    assert.equal(router.githubClient.requests.length, 1);

    const request = requestAt(router.githubClient.requests, 0);
    assert.equal(request.type, 'issue');
    assert.match(inputString(request, 'title'), /FA Backend Error Logs/);
    assert.match(inputString(request, 'body'), /Status: firing/);
    assert.match(inputString(request, 'body'), /Service: chat-service/);
    assert.match(inputString(request, 'body'), /Environment: dev/);
    assert.match(inputString(request, 'body'), /Severity: warning/);
    assert.match(inputString(request, 'body'), /Grafana: https:\/\/grafana\.example\.invalid/);
    assert.match(inputString(request, 'body'), /Loki query: `\{app="fishing-assistant"/);
    assert.match(inputString(request, 'body'), /Runbook:/);
    assert.match(inputString(request, 'body'), /Deployment SHA: abc123/);
    assert.match(
      inputString(request, 'body'),
      /This issue was created for investigation\. It did not modify code or deploy\./
    );
  } finally {
    await router.close();
  }
});

test('issue body redacts selected annotation fields and truncates large payloads', async () => {
  const router = await startRouter();
  try {
    const payload = createGrafanaPayload({
      annotations: {
        loki_query: '{app="fishing-assistant"} |= "token=super-secret-provider-token"',
        grafana_rule_url: 'https://grafana.example.invalid/rule?token=secret-url-token',
      },
    });
    payload.extra = 'x'.repeat(40_000);

    const response = await postGrafana(router.url, payload);
    assert.equal(response.status, 202);

    const request = requestAt(router.githubClient.requests, 0);
    assert.equal(request.type, 'issue');
    assert.doesNotMatch(inputString(request, 'body'), /super-secret-provider-token/);
    assert.doesNotMatch(inputString(request, 'body'), /secret-url-token/);
    assert.match(inputString(request, 'body'), /\[TRUNCATED\]/);
  } finally {
    await router.close();
  }
});

test('alert fingerprint dedupes repeated active alerts within the configured window', async () => {
  const router = await startRouter({
    dedupeStore: createDedupeStore({ dedupeWindowMs: 60_000 }),
  });
  try {
    const first = await postGrafana(router.url, createGrafanaPayload());
    const second = await postGrafana(router.url, createGrafanaPayload());
    assert.equal(first.status, 202);
    assert.equal(second.status, 202);
    assert.equal(
      router.githubClient.requests.filter((request) => request.type === 'issue').length,
      1
    );
    assert.equal((await second.json()).deduped, 1);
  } finally {
    await router.close();
  }
});

test('repeated active alerts extend the dedupe window for a long incident', async () => {
  const store = createDedupeStore({ dedupeWindowMs: 1_000 });
  const firstIssue = { number: 1, html_url: 'https://github.example.invalid/issues/1' };

  assert.equal(store.shouldCreateActive('fingerprint', 0), true);
  store.beginCreate('fingerprint', 0);
  store.rememberActive('fingerprint', firstIssue, 0);
  assert.equal(store.shouldCreateActive('fingerprint', 900), false);
  store.rememberDuplicate('fingerprint', 900);
  assert.equal(store.shouldCreateActive('fingerprint', 1_500), false);
  assert.equal(store.shouldCreateActive('fingerprint', 2_100), true);
});

test('resolved alerts comment on an existing issue instead of creating a new one', async () => {
  const router = await startRouter();
  try {
    assert.equal((await postGrafana(router.url, createGrafanaPayload())).status, 202);
    assert.equal(
      (await postGrafana(router.url, createGrafanaPayload({ status: 'resolved' }))).status,
      202
    );

    assert.equal(
      router.githubClient.requests.filter((request) => request.type === 'issue').length,
      1
    );
    assert.equal(
      router.githubClient.requests.filter((request) => request.type === 'comment').length,
      1
    );
  } finally {
    await router.close();
  }
});

test('confirmed Grafana incident remains deduped across a long retry and restart, resolving the matching issue once', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'fa-alert-incidents-'));
  const githubClient = createFakeGithubClient();
  const stateFile = join(temp, 'incidents.json');
  const first = { startsAt: '2026-12-19T13:00:00Z' };
  const equivalent = { startsAt: '2026-12-19T14:00:00+01:00' };
  const second = { startsAt: '2026-12-19T18:00:00Z' };
  let router = await startRouter({
    githubClient,
    dedupeStore: createDedupeStore({ stateFile, dedupeWindowMs: 1 }),
  });
  try {
    assert.equal((await postGrafana(router.url, createGrafanaPayload(first))).status, 202);
    await delay(15);
    assert.equal(
      (await (await postGrafana(router.url, createGrafanaPayload(equivalent))).json()).deduped,
      1
    );
    await router.close();
    router = await startRouter({
      githubClient,
      dedupeStore: createDedupeStore({ stateFile, dedupeWindowMs: 1 }),
    });
    assert.equal(
      (await (await postGrafana(router.url, createGrafanaPayload(first))).json()).deduped,
      1
    );
    assert.equal(
      (await (await postGrafana(router.url, createGrafanaPayload(second))).json()).created,
      1
    );
    const resolved = createGrafanaPayload({ ...equivalent, status: 'resolved' });
    assert.equal((await (await postGrafana(router.url, resolved)).json()).commented, 1);
    assert.equal((await (await postGrafana(router.url, resolved)).json()).commented, 0);
    assert.deepEqual(
      githubClient.requests.map(({ type }) => type),
      ['issue', 'issue', 'comment']
    );
    assert.equal(requestAt(githubClient.requests, 2).input['issueNumber'], 101);
    assert.equal(statSync(stateFile).mode & 0o777, 0o600);
  } finally {
    await router.close();
    rmSync(temp, { recursive: true, force: true });
  }
});

test('overlapping receipts for one Grafana incident create one issue', async () => {
  const githubClient = createFakeGithubClient();
  const create = githubClient.createIssue;
  githubClient.createIssue = async (input) => {
    await delay(25);
    return create(input);
  };
  const router = await startRouter({ githubClient });
  try {
    const payload = createGrafanaPayload({ startsAt: '2026-12-19T13:00:00Z' });
    const results = await Promise.all([
      postGrafana(router.url, payload),
      postGrafana(router.url, payload),
    ]);
    assert.deepEqual(
      results.map((r) => r.status),
      [202, 202]
    );
    assert.equal(githubClient.requests.filter((r) => r.type === 'issue').length, 1);
  } finally {
    await router.close();
  }
});

test('does not silently replace untrusted or corrupt alert incident state', () => {
  const temp = mkdtempSync(join(tmpdir(), 'fa-alert-incidents-invalid-'));
  const stateFile = join(temp, 'incidents.json');
  try {
    writeFileSync(stateFile, '[]', { mode: 0o600 });
    chmodSync(stateFile, 0o644);
    assert.throws(() => createDedupeStore({ stateFile }), /cannot be loaded safely/);
    chmodSync(stateFile, 0o600);
    writeFileSync(stateFile, '[["synthetic",{"issueNumber":0,"lastActiveAt":1}]]');
    assert.throws(() => createDedupeStore({ stateFile }), /cannot be loaded safely/);
    writeFileSync(
      stateFile,
      '[["synthetic",{"lastActiveAt":1,"pending":"create","marker":"invalid"}]]'
    );
    assert.throws(() => createDedupeStore({ stateFile }), /cannot be loaded safely/);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('no GitHub request is sent until the create intent can be saved', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'fa-alert-incidents-write-'));
  const parent = join(temp, 'not-yet-available');
  const stateFile = join(parent, 'incidents.json');
  const router = await startRouter({ dedupeStore: createDedupeStore({ stateFile }) });
  try {
    const payload = createGrafanaPayload({ startsAt: '2026-12-19T13:00:00Z' });
    assert.equal((await postGrafana(router.url, payload)).status, 503);
    assert.equal((await postGrafana(router.url, payload)).status, 503);
    assert.equal(router.githubClient.requests.length, 0);
    mkdirSync(parent, { mode: 0o700 });
    const retry = await postGrafana(router.url, payload);
    assert.equal(retry.status, 202);
    assert.equal((await retry.json()).created, 1);
    assert.equal(router.githubClient.requests.length, 1);
    assert.equal(statSync(stateFile).mode & 0o777, 0o600);
  } finally {
    await router.close();
    rmSync(temp, { recursive: true, force: true });
  }
});

test('a failed atomic rename does not block retry or touch a foreign temporary file', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'fa-alert-incidents-rename-'));
  const stateFile = join(temp, 'incidents.json');
  const foreign = join(temp, 'unrelated.tmp');
  const router = await startRouter({ dedupeStore: createDedupeStore({ stateFile }) });
  try {
    // Both paths are local fixtures. The directory fails rename after the router writes its temp.
    mkdirSync(stateFile);
    writeFileSync(foreign, 'foreign state');
    const payload = createGrafanaPayload();
    assert.equal((await postGrafana(router.url, payload)).status, 503);
    assert.deepEqual(readdirSync(temp).sort(), ['incidents.json', 'unrelated.tmp']);
    assert.equal(router.githubClient.requests.length, 0);
    rmSync(stateFile, { recursive: true });
    const retry = await postGrafana(router.url, payload);
    assert.equal(retry.status, 202);
    assert.equal((await retry.json()).created, 1);
    assert.equal(readFileSync(foreign, 'utf8'), 'foreign state');
    assert.deepEqual(readdirSync(temp).sort(), ['incidents.json', 'unrelated.tmp']);
  } finally {
    await router.close();
    rmSync(temp, { recursive: true, force: true });
  }
});

test('a directory sync failure after rename retains the intent and starts no GitHub request', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'fa-alert-incidents-fsync-'));
  const stateFile = join(temp, 'incidents.json');
  const githubClient = createFakeGithubClient();
  /** @type {string[]} */
  const observedStates = [];
  let router = await startRouter({
    githubClient,
    dedupeStore: createDedupeStore({
      stateFile,
      syncDirectory(fd) {
        observedStates.push(readFileSync(stateFile, 'utf8'));
        if (observedStates.length === 1) throw new Error('test: disk sync failed after rename');
        fsyncSync(fd);
      },
    }),
  });
  try {
    const delivery = createGrafanaPayload();
    const failed = await postGrafana(router.url, delivery);
    assert.equal(failed.status, 503);
    assert.deepEqual(await failed.json(), { error: 'alert delivery requires reconciliation' });
    const onDisk = readFileSync(stateFile, 'utf8');
    assert.equal(observedStates[0], onDisk);
    assert.equal(JSON.parse(onDisk)[0][1].pending, 'create');
    assert.equal(githubClient.requests.length, 0);

    assert.equal((await postGrafana(router.url, delivery)).status, 503);
    assert.deepEqual(observedStates, [onDisk, onDisk]);
    assert.equal(githubClient.requests.length, 0);
    await router.close();
    router = await startRouter({ githubClient, dedupeStore: createDedupeStore({ stateFile }) });
    assert.equal((await postGrafana(router.url, delivery)).status, 503);
    assert.equal(githubClient.requests.length, 0);
    assert.deepEqual(readdirSync(temp), ['incidents.json']);
  } finally {
    await router.close();
    rmSync(temp, { recursive: true, force: true });
  }
});

test('GitHub deadline includes the response body and releases the next queued incident', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'fa-alert-incidents-deadline-'));
  let requests = 0;
  const github = createServer((request, response) => {
    request.resume();
    requests += 1;
    response.writeHead(201, { 'content-type': 'application/json' });
    if (requests === 1) {
      // The client has received headers and part of the JSON, but the body
      // does not complete within the test deadline.
      response.write('{"number":');
      setTimeout(() => response.end('101}'), 1500).unref();
      github.emit('body-started');
      return;
    }
    response.end('{"number":102}');
  });
  github.listen(0, '127.0.0.1');
  await once(github, 'listening');
  const { port } = /** @type {import('node:net').AddressInfo} */ (github.address());
  const githubApi = createGitHubIssuesClient({
    repository: 'test/test',
    token: 'fixture-only',
    timeoutMs: 250,
    fetchImpl: (_url, init) => fetch(`http://127.0.0.1:${port}/issues`, init),
  });
  const githubClient = createFakeGithubClient();
  githubClient.createIssue = async (input) => {
    const result = await githubApi.createIssue(input);
    return { number: result.number, html_url: result.html_url ?? '' };
  };
  const stateFile = join(temp, 'incidents.json');
  const router = await startRouter({ githubClient, dedupeStore: createDedupeStore({ stateFile }) });
  try {
    const observed = once(github, 'body-started');
    const stuck = createGrafanaPayload({ fingerprint: 'github-deadline' });
    const first = postGrafana(router.url, stuck);
    await observed;
    const next = postGrafana(router.url, createGrafanaPayload({ fingerprint: 'still-delivered' }));
    const timedOut = await first;
    assert.equal(timedOut.status, 503);
    assert.deepEqual(await timedOut.json(), { error: 'alert delivery requires reconciliation' });
    const delivered = await next;
    assert.equal(delivered.status, 202);
    assert.equal((await delivered.json()).created, 1);
    assert.equal((await postGrafana(router.url, stuck)).status, 503);
    assert.equal(requests, 2);
    const state = new Map(JSON.parse(readFileSync(stateFile, 'utf8')));
    assert.deepEqual(
      [state.get('github-deadline').pending, state.get('still-delivered').issueNumber],
      ['create', 102]
    );
  } finally {
    await router.close();
    github.close();
    github.closeAllConnections();
    await once(github, 'close');
    rmSync(temp, { recursive: true, force: true });
  }
});

test('a confirmed GitHub response can be saved on retry without repeating the effect', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'fa-alert-incidents-confirmed-'));
  const parent = join(temp, 'live');
  const paused = join(temp, 'paused');
  const stateFile = join(parent, 'incidents.json');
  mkdirSync(parent);
  const githubClient = createFakeGithubClient();
  const create = githubClient.createIssue;
  githubClient.createIssue = async (input) => {
    const result = await create(input);
    // Hide the fixture containing the durable intent; the fake API confirms
    // success while the subsequent receipt write cannot reach that directory.
    renameSync(parent, paused);
    mkdirSync(parent);
    mkdirSync(stateFile);
    return result;
  };
  const router = await startRouter({ githubClient, dedupeStore: createDedupeStore({ stateFile }) });
  try {
    const delivery = createGrafanaPayload();
    assert.equal((await postGrafana(router.url, delivery)).status, 503);
    assert.equal((await postGrafana(router.url, delivery)).status, 503);
    assert.equal(githubClient.requests.length, 1);
    const [[, intent]] = JSON.parse(readFileSync(join(paused, 'incidents.json'), 'utf8'));
    assert.equal(intent.pending, 'create');
    assert.deepEqual(readdirSync(parent), ['incidents.json']);
    rmSync(parent, { recursive: true });
    renameSync(paused, parent);
    const retry = await postGrafana(router.url, delivery);
    assert.equal(retry.status, 202);
    assert.equal((await retry.json()).deduped, 1);
    const [[, receipt]] = JSON.parse(readFileSync(stateFile, 'utf8'));
    assert.equal(receipt.issueNumber, 101);
    assert.equal(receipt.pending, undefined);
    assert.equal(githubClient.requests.length, 1);
  } finally {
    await router.close();
    rmSync(temp, { recursive: true, force: true });
  }
});

for (const operation of /** @type {const} */ (['create', 'resolve'])) {
  test(`an ambiguous GitHub ${operation} is not replayed after restart`, async () => {
    const temp = mkdtempSync(join(tmpdir(), 'fa-alert-incidents-ambiguous-'));
    const stateFile = join(temp, 'incidents.json');
    const githubClient = createFakeGithubClient();
    const lostResponse = new Error('test: external effect committed, then connection closed');
    const start = () =>
      startRouter({
        githubClient,
        dedupeStore: createDedupeStore({ stateFile, dedupeWindowMs: 1 }),
      });
    const create = githubClient.createIssue;
    const comment = githubClient.commentOnIssue;
    const firing = createGrafanaPayload({ startsAt: '2026-12-19T13:00:00Z' });
    const resolved = createGrafanaPayload({ startsAt: '2026-12-19T13:00:00Z', status: 'resolved' });
    const delivery = operation === 'create' ? firing : resolved;
    /** @type {{ body: string; state: string; mode: number }[]} */
    const effectObservations = [];
    /** @param {{ body: string }} input */
    const captureBeforeEffect = (input) => {
      effectObservations.push({
        body: input.body,
        state: existsSync(stateFile) ? readFileSync(stateFile, 'utf8') : '',
        mode: existsSync(stateFile) ? statSync(stateFile).mode & 0o777 : 0,
      });
    };
    let router = await start();
    try {
      if (operation === 'create') {
        githubClient.createIssue = async (input) => {
          if (input.title.includes('FA Backend Error Logs')) {
            captureBeforeEffect(input);
            await create(input);
            throw lostResponse;
          }
          return create(input);
        };
      } else {
        assert.equal((await postGrafana(router.url, firing)).status, 202);
        githubClient.commentOnIssue = async (input) => {
          captureBeforeEffect(input);
          await comment(input);
          throw lostResponse;
        };
      }

      const first = await postGrafana(router.url, delivery);
      assert.equal(first.status, 503);
      const expectedEffects = operation === 'create' ? ['issue'] : ['issue', 'comment'];
      assert.deepEqual(
        githubClient.requests.map(({ type }) => type),
        expectedEffects
      );
      await router.close();
      router = await start();
      await delay(15);
      const repeat = await postGrafana(router.url, delivery);
      assert.equal(repeat.status, 503);
      assert.deepEqual(
        githubClient.requests.map(({ type }) => type),
        expectedEffects
      );
      assert.equal(effectObservations.length, 1);
      const observation = effectObservations.at(0);
      assert.ok(observation);
      const [[, intent]] = JSON.parse(observation.state);
      assert.equal(intent.pending, operation);
      assert.ok(
        observation.body.includes(`<!-- fa-alert-${operation}:${String(intent.marker)} -->`)
      );
      assert.equal(observation.mode, 0o600);
      assert.deepEqual(await first.json(), { error: 'alert delivery requires reconciliation' });
      assert.deepEqual(await repeat.json(), { error: 'alert delivery requires reconciliation' });
      assert.equal((await postGrafana(router.url, firing)).status, 503);
      assert.deepEqual(
        githubClient.requests.map(({ type }) => type),
        expectedEffects
      );
      assert.deepEqual(JSON.parse(readFileSync(stateFile, 'utf8'))[0][1], intent);

      const other = createGrafanaPayload({
        fingerprint: 'unrelated-incident',
        startsAt: '2026-12-19T13:00:00Z',
        labels: { alertname: 'Unrelated incident' },
      });
      const mixed = { ...delivery, alerts: [...delivery.alerts, ...other.alerts] };
      assert.equal((await postGrafana(router.url, mixed)).status, 503);
      assert.deepEqual(
        githubClient.requests.map(({ type }) => type),
        [...expectedEffects, 'issue']
      );
      assert.equal((await postGrafana(router.url, mixed)).status, 503);
      assert.deepEqual(
        githubClient.requests.map(({ type }) => type),
        [...expectedEffects, 'issue']
      );
      assert.equal((await postGrafana(router.url, other)).status, 202);
    } finally {
      await router.close();
      rmSync(temp, { recursive: true, force: true });
    }
  });
}

test('payload redaction removes tokens and auth headers', () => {
  const redacted = redactPayload({
    token: 'grafana-token',
    nested: {
      authorization: 'Bearer secret',
      safe: 'kept',
    },
    alerts: [
      {
        labels: {
          apiKey: 'provider-key',
        },
      },
    ],
  });

  assert.deepEqual(redacted, {
    token: '[REDACTED]',
    nested: {
      authorization: '[REDACTED]',
      safe: 'kept',
    },
    alerts: [
      {
        labels: {
          apiKey: '[REDACTED]',
        },
      },
    ],
  });
});
