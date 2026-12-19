import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { renderHomeProdMonitoring } from './render-home-prod-monitoring.mjs';

const spec = JSON.parse(renderHomeProdMonitoring('manifest'));
const dashboard = JSON.parse(
  readFileSync(new URL('./grafana/dashboard-fa-logs.json', import.meta.url), 'utf8')
);
const probe = renderHomeProdMonitoring('app-probe');

/** @typedef {{ status: number; body: string; json(path: string): string }} ProbeResponse */
/** @typedef {[string, string, null, { redirects: number; timeout: string }]} ProbeRequest */
/** @type {ProbeResponse} */
const ok = {
  status: 200,
  body: '<div id="root"></div>',
  json: (path) =>
    path === 'sha' ? 'a'.repeat(40) : path === 'repository' ? 'pbuchman/fishing-assistant' : 'ok',
};
const routes = {
  web: '/',
  version: '/version.json',
  chat: '/api/chat/health',
  knowledge: '/api/knowledge/health',
  usage: '/api/llm-usage/health',
  users: '/api/users/health',
};

/** @param {Record<string, Partial<ProbeResponse>>} [override] */
function runProbe(override = {}) {
  const mockedProbe = probe
    .replace("import { check } from 'k6';", '')
    .replace("import exec from 'k6/execution';", '')
    .replace("import http from 'k6/http';", '')
    .replace('export default function verifyFaProduction()', 'function verifyFaProduction()');
  assert.notEqual(mockedProbe, probe);
  runInNewContext(`${mockedProbe}\nverifyFaProduction();`, {
    http: {
      /** @param {Record<string, ProbeRequest>} requests */
      batch(requests) {
        assert.deepEqual(Object.keys(requests).sort(), Object.keys(routes).sort());
        return Object.fromEntries(
          Object.entries(routes).map(([name, path]) => {
            const request = requests[name];
            assert.ok(request);
            assert.equal(request[0], 'GET');
            assert.equal(request[1], `https://fishing-assistant.online${path}`);
            assert.equal(request[2], null);
            assert.equal(request[3].redirects, 0);
            assert.equal(request[3].timeout, '8s');
            assert.deepEqual(Object.keys(request[3]).sort(), ['redirects', 'timeout']);
            return [name, { ...ok, ...override[name] }];
          })
        );
      },
    },
    /** @param {ProbeResponse} response @param {Record<string, (response: ProbeResponse) => boolean>} predicates */
    check(response, predicates) {
      return Object.values(predicates).every((predicate) => predicate(response));
    },
    exec: {
      test: {
        /** @param {string} message */
        abort(message) {
          throw new Error(message);
        },
      },
    },
  });
}

test('the external app check requires real, direct web and service responses', () => {
  assert.doesNotThrow(() => runProbe());
  for (const service of ['web', 'version', 'chat', 'knowledge', 'usage', 'users']) {
    assert.throws(() => runProbe({ [service]: { status: 302 } }), new RegExp(`failed: ${service}`));
  }
  assert.throws(() => runProbe({ web: { body: '<html>unrelated</html>' } }), /failed: web/);
  assert.throws(() => runProbe({ version: { json: () => 'not-a-release' } }), /failed: version/);
  assert.throws(() => runProbe({ version: { json: () => 'a'.repeat(40) } }), /failed: version/);
  assert.throws(() => runProbe({ users: { json: () => 'error' } }), /failed: users/);
  assert.doesNotThrow(() => runProbe());
});

test('production routing, signal windows and read-only synthetic gates stay separate', () => {
  assert.deepEqual(spec.labels, { app: 'fishing-assistant', env: 'prod', host: 'home-dev' });
  assert.deepEqual(spec.subscriptions.router.match, {
    app: 'fishing-assistant',
    env: 'prod',
    fa_delivery: 'router',
  });
  assert.equal(spec.subscriptions.router.contact, 'fka-alert-router');
  assert.equal(spec.subscriptions.independent.mode, 'direct-contact');
  assert.equal(spec.subscriptions.independent.contact, 'fa-prod-operator-email');
  assert.equal(spec.rules.length, 5);
  const rules = new Map(spec.rules.map((/** @type {{ uid: string }} */ rule) => [rule.uid, rule]));
  assert.equal(rules.size, spec.rules.length);
  const availability = rules.get('fa-home-prod-unavailable');
  assert.equal(availability.for, '5m');
  assert.match(availability.queries[0].expr, /timestamp\(probe_success/);
  const heartbeat = rules.get('fa-home-prod-alloy-heartbeat-missing');
  assert.equal(heartbeat.for, '0m');
  assert.match(heartbeat.queries[0].expr, /absent_over_time.*alloy-heartbeat.*\[15m\]/);
  const errors = rules.get('fa-home-prod-api-repeated-5xx');
  assert.equal(errors.condition, '$A >= 3');
  assert.match(
    errors.queries[0].expr,
    /request completed.*res.statusCode.*code >= 500 and code < 600.*\[5m\]/
  );
  const delivery = rules.get('fa-home-prod-alert-delivery-failed');
  assert.equal(delivery.delivery, 'independent');
  assert.equal(
    spec.rules.filter((/** @type {{ delivery: string }} */ rule) => rule.delivery === 'independent')
      .length,
    1
  );
  assert.match(delivery.queries[0].expr, /event="fa_alert_delivery_failed"/);
  assert.match(delivery.queries[1].expr, /fa-home-prod-alert-endpoint/);
  assert.equal(delivery.queries[2].source, 'grafana-notification-history');
  assert.equal(delivery.condition, '$A > 0 || $B > 0 || $C > 0');
  assert.match(delivery.queries[2].expr, /from="notify-history-events"/);
  assert.match(delivery.queries[2].expr, /rules="ruleUIDs"/);
  assert.match(
    delivery.queries[2].expr,
    /delivery_error!="" or contact!="fka-alert-router" or notifier!="webhook"/
  );
  for (const rule of spec.rules) {
    const uid = String(rule.uid);
    const suffix = uid.replace(/^fa-home-prod-/, '');
    assert.equal(delivery.queries[2].expr.includes(suffix), rule.delivery !== 'independent');
  }
  assert.equal(spec.checks.webhook.method, 'POST');
  assert.equal(spec.checks.webhook.expectedStatus, 401);
  assert.equal(spec.checks.webhook.followRedirects, false);
  assert.equal(spec.checks.webhook.requireTls, true);
  assert.equal(spec.checks.webhook.bodyRegexInvert, true);
  assert.equal(Object.hasOwn(spec.checks.webhook, 'headers'), false);
  assert.match('{"error":"unauthorized"}', new RegExp(spec.checks.webhook.bodyMustMatch));
  const executions =
    31 *
    24 *
    3600 *
    (1 / spec.checks.app.frequencySeconds + 1 / spec.checks.webhook.frequencySeconds);
  assert.equal(executions, 66_960);
});

test('the heartbeat uses only the existing private FA journal namespace and a constant signal', () => {
  const service = readFileSync(new URL('./fa-alloy-heartbeat.service', import.meta.url), 'utf8');
  const timer = readFileSync(new URL('./fa-alloy-heartbeat.timer', import.meta.url), 'utf8');
  assert.match(service, /^LogNamespace=fa-dev$/m);
  assert.match(service, /^User=fa-alloy$/m);
  assert.match(service, /^ExecStart=\/usr\/bin\/echo fa_alloy_heartbeat_v1$/m);
  assert.match(service, /^PrivateNetwork=true$/m);
  assert.doesNotMatch(service, /EnvironmentFile|Groups=|docker|nginx/);
  assert.match(timer, /^OnUnitActiveSec=1min$/m);
  assert.match(timer, /^Unit=fa-alloy-heartbeat.service$/m);
});

test('the existing logs dashboard defaults to PROD and uses the same scoped 5xx source', () => {
  const labels = dashboard.templating.list.find(
    (/** @type {{ name: string }} */ item) => item.name === 'env'
  );
  assert.deepEqual(labels.current.value, ['prod']);
  const errors = dashboard.panels.find((/** @type {{ id: number }} */ panel) => panel.id === 9);
  const matchingRule = spec.rules.find(
    (/** @type {{ uid: string }} */ rule) => rule.uid === 'fa-home-prod-api-repeated-5xx'
  );
  assert.equal(errors.targets[0].expr, matchingRule.queries[0].expr);
});
