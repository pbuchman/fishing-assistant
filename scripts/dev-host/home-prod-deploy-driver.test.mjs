import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const driver = readFileSync(new URL('../deploy/deploy-dev.sh', import.meta.url), 'utf8');

/**
 * @param {string} before
 * @param {string} after
 */
function excerpt(before, after) {
  const start = driver.indexOf(`${before}() {`);
  const end = driver.indexOf(`${after}() {`, start);
  assert.ok(start >= 0 && end > start);
  return driver.slice(start, end);
}

/**
 * @param {string} profile
 * @param {string} host
 * @param {string} branch
 */
function profileResult(profile, host, branch) {
  const script =
    excerpt('configure_home_dev_target', 'normalize_origin') +
    `
    fail() { printf '%s\\n' "$1" >&2; exit 1; }
    direnv() { printf '%s\\n' "$PROFILE"; }
    hostname() { printf '%s\\n' "$HOSTNAME"; }
    FA_DEV_REPO_PATH=.
    FA_DEV_ORIGIN=https://dev.fishing-assistant.online
    source_repo=https://github.com/pbuchman/fishing-assistant.git
    remote_url="$source_repo"
    branch="$BRANCH"
    active_environment=dev
    configure_home_dev_target
    printf '%s %s\\n' "$active_environment" "$FA_DEV_ORIGIN"
  `;
  return spawnSync('bash', ['-e', '-c', script], {
    encoding: 'utf8',
    env: { ...process.env, PROFILE: profile, HOSTNAME: host, BRANCH: branch },
  });
}

test('the legacy profile does not cut over and the prod profile requires the canonical host and branch', () => {
  const legacy = profileResult('legacy', 'home-dev', 'main');
  assert.equal(legacy.status, 0);
  assert.equal(legacy.stdout, 'dev https://dev.fishing-assistant.online\n');
  const prod = profileResult('https://fishing-assistant.online', 'home-dev', 'main');
  assert.equal(prod.status, 0);
  assert.equal(prod.stdout, 'prod https://fishing-assistant.online\n');
  assert.equal(profileResult('https://fishing-assistant.online', 'other-host', 'main').status, 1);
  assert.equal(profileResult('https://fishing-assistant.online', 'home-dev', 'feature').status, 1);
  assert.equal(profileResult('https://other.invalid', 'home-dev', 'main').status, 1);
});

test('direct edge health never treats a redirect as success', () => {
  const script =
    excerpt('wait_for_edge_health', 'ensure_dev_env_files') +
    `
    fail() { printf '%s\\n' "$1" >&2; exit 1; }
    curl() { printf '%s' "$STATUS"; }
    sleep() { SECONDS=$((SECONDS + 100)); }
    wait_for_edge_health https://fishing-assistant.online/api/users/health
  `;
  /** @type {Array<[string, number]>} */
  const cases = [
    ['200', 0],
    ['302', 1],
    ['503', 1],
  ];
  for (const [status, result] of cases) {
    assert.equal(
      spawnSync('bash', ['-e', '-c', script], {
        env: { ...process.env, STATUS: status },
      }).status,
      result
    );
  }
});
