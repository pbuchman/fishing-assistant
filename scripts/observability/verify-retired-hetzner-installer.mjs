const retiredInstaller = `#!/usr/bin/env bash
set -euo pipefail

printf '%s\\n' 'Hetzner observability installer retired; no deployment performed. See docs/operations/fa-home-prod-monitoring.md.' >&2
exit 1`;

export const invalidRetiredInstaller =
  'scripts/hetzner/install-observability.sh must be the unconditional retired stub without install commands';

/** @param {string} source */
export function isRetiredHetznerInstaller(source) {
  return source.trimEnd() === retiredInstaller;
}
