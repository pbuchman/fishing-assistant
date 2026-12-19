import { check } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';

const origin = '${FA_PUBLIC_ORIGIN}';
const endpoints = {
  web: '/',
  version: '/version.json',
  chat: '/api/chat/health',
  knowledge: '/api/knowledge/health',
  usage: '/api/llm-usage/health',
  users: '/api/users/health',
};

/** @param {string} name @param {import('k6/http').ProbeResponse | undefined} response */
function isHealthy(name, response) {
  if (!response || response.status !== 200) return false;
  try {
    if (name === 'web') return response.body?.includes('<div id="root"></div>') === true;
    if (name === 'version') {
      const sha = response.json('sha');
      return (
        response.json('repository') === 'pbuchman/fishing-assistant' &&
        typeof sha === 'string' &&
        /^[a-f0-9]{40}$/.test(sha)
      );
    }
    return response.json('data.status') === 'ok';
  } catch {
    return false;
  }
}

export default function verifyFaProduction() {
  const responses = http.batch(
    Object.fromEntries(
      Object.entries(endpoints).map(([name, path]) => [
        name,
        ['GET', `${origin}${path}`, null, { redirects: 0, timeout: '8s' }],
      ])
    )
  );
  const failures = Object.keys(endpoints).filter(
    (name) => !check(responses[name], { [name]: (response) => isHealthy(name, response) })
  );
  // A failed assertion or aborting only the iteration would report a
  // successful k6 process. Fail the check run, without logging response data.
  if (failures.length > 0) exec.test.abort(`FA production checks failed: ${failures.join(', ')}`);
}
