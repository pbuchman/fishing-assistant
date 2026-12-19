---
name: deploy
description: Activate a verified Fishing Assistant main revision on its sole Home Dev production runtime.
---

# Fishing Assistant deployment

Use only in `pbuchman/fishing-assistant`. Read the
[Home Dev runbook](../../../docs/operations/home-dev-prod-cutover.md) before
deployment or ingress changes. The host is named `home-dev`, but it now runs
the single deployed production service. Never deploy to the retired Hetzner
origin or create another deployed environment.

## Normal activation

1. Confirm the full SHA, a clean worktree, and successful required GitHub
   checks for the exact PR head. Review before merging. The signed GitHub main
   webhook queues production attempts only for the local Home Dev runtime.
2. On merge, record the resulting main SHA and check the successful push
   `ci.yml` for exactly that revision. Confirm the webhook accepted the push
   and the local activation completed. If the webhook is stopped, or the
   accepted job did not start, verify effects and queue state before retrying.
3. For deliberate manual activation, use the existing Home Dev deploy clone.
   Require exact main history and successful GitHub CI before selecting the
   merged SHA. Run the existing driver (its filename is historical):

   ```bash
   scripts/deploy/deploy-dev.sh --branch main --sha "$sha"
   ```

   Use the protected production env and the Home Dev-owned deployment lock.
   Do not select another host, key, database, data project or Auth0 client.

4. Confirm the exact active SHA on the host and with the direct public
   `/version.json`; `node scripts/dev-host/verify-home-prod-public.mjs "$sha"`
   checks the direct production edge and health without following redirects.
   The read-only GitHub workflow `verify-production.yml` additionally checks
   exact current main and its push CI; it does not deploy or control the host.
5. For recovery, use the previous verified revision on Home Dev with the
   approved rollback sequence. Do not restore the retired origin or rerun a
   data migration.

Report the selected main SHA, exact CI run, webhook/activation result, active
and public revision, probes, and any unverified condition separately.
