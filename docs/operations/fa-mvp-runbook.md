# FA Runtime Operations Runbook

This runbook covers deploy/runtime operations for Fishing Assistant.
Use `README.md` for local development and architecture orientation. Use
`docs/operations/fa-observability-runbook.md` for Grafana, Loki, Alloy, and
alert-router operations.

## Environments

- PROD: `home-dev` (Tailscale), PM2, Caddy and the Home Dev tunnel, domain
  `https://fishing-assistant.online`, checkout `$HOME/deploy/fishing-assistant`.
  The former hosted DEV name can serve as an alias for this same instance.
- GCP: retained data plane. Keep the existing project, database and access.

## Secrets

Do not commit:

- `$HOME/.config/gcloud/fa-admin-key.json`
- `.env.dev.local`
- `.env.prod.local`
- `.envrc`
- `/etc/fa/keys/provisioner-sa-key.json`
- `/etc/fa/keys/runtime-sa-key.json`

Runtime Secret Manager entries:

- `FA_INTERNAL_AUTH_TOKEN`
- `FA_INTERNAL_AUTH_TOKEN_PREVIOUS`
- `FA_DEV_OPENROUTER_APP_API_KEY`
- `FA_DEV_MINIMAX_APP_API_KEY`
- `FA_OPENROUTER_APP_API_KEY` (retired shared secret retained for rollback)
- `FA_PROD_OPENROUTER_APP_API_KEY`
- `FA_PROD_MINIMAX_APP_API_KEY`
- `FA_OPENAI_APP_API_KEY`
- `FA_GEMINI_APP_API_KEY`

Local and DEV env rendering reads `FA_DEV_OPENROUTER_APP_API_KEY` and
`FA_DEV_MINIMAX_APP_API_KEY`, then writes runtime
`FA_OPENROUTER_APP_API_KEY` and `FA_MINIMAX_APP_API_KEY`. PROD env rendering
reads `FA_PROD_OPENROUTER_APP_API_KEY` and
`FA_PROD_MINIMAX_APP_API_KEY`, then writes the same runtime env names. Keep
the retired shared OpenRouter secret until all deployed and local paths have
been rotated and smoke-tested.

Provisioning-only Secret Manager entry:

- `FA_CLOUDFLARE_DNS_API_TOKEN`

`FA_CLOUDFLARE_DNS_API_TOKEN` is not runtime config. Certificate provisioning
fetches it directly with the provisioner key and writes only the root-owned
certbot credentials file.

## Public Homepage

Production homepage entry routes `/` and `/index.html` are public and must
return `200` without an extra edge password. `/app` remains protected by Auth0
inside the product UI, and `/api/*/internal/*` remains blocked at the edge.

## Production Credential Matrix

The credential matrix below records legacy GCP IAM contracts preserved by static
checks. It is not a recommendation to provision or copy a Hetzner key to Home
Dev. Use the existing protected Home Dev configuration.

This section retains the operator-facing checklist for production key installation (historical),
read-only runtime mounting, rotation, and old-key revocation.

| Identity                 | Purpose                                                                                            | Key location                                                                                         | Permissions and ownership                                                | Allowed roles                                                                                                                                | Forbidden roles and uses                                                                                                                                        | Rotation                                                                                                               |
| ------------------------ | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `fa-admin`               | Bootstrap Terraform and retained GCP data-plane administration from trusted operator environments. | Local operator key only; never GitHub Actions or production runtime.                                 | Out-of-band install; local-only restrictive file permissions.            | Bootstrap IAM and service-account administration needed to maintain the retained GCP data plane.                                             | No app runtime use, no Hetzner copy, no GitHub Actions deploy key, no production `GOOGLE_APPLICATION_CREDENTIALS`.                                              | Rotate before launch, at least quarterly, and after suspected exposure; revoke old keys after replacement smoke tests. |
| `fa-hetzner-provisioner` | Read explicit runtime and provisioning Secret Manager allowlists during deploy/provisioning.       | `/etc/fa/keys/provisioner-sa-key.json`.                                                              | `root:deploy` or stricter, mode `0400` or `0440`; installed out-of-band. | `roles/secretmanager.secretAccessor` only on explicit runtime/provisioning secrets; approved backup-bucket grant where Terraform defines it. | No Firestore runtime roles, owner/editor, service-account admin, service-account key admin, broad project admin roles, or PM2 runtime use.                      | Rotate at least quarterly and after suspected exposure; revoke old keys after replacement deploy and smoke tests.      |
| `fa-hetzner-runtime`     | Firestore access for production PM2 services inside the Docker container.                          | Host `/etc/fa/keys/runtime-sa-key.json`, mounted read-only to `/run/secrets/fa-runtime-sa-key.json`. | `root:deploy` or stricter, mode `0440`; Docker mount must be read-only.  | Firestore access only, currently `roles/datastore.user` until a narrower custom role exists.                                                 | No Secret Manager accessor, owner/editor, service-account admin, service-account key admin, broad project admin roles, provisioning use, or GitHub Actions use. | Rotate at least quarterly and after suspected exposure; revoke old keys after container smoke tests pass.              |

Operator checklist:

- Install provisioner and runtime keys out-of-band.
- Do not put private key JSON in Terraform variables, Terraform state, GitHub
  secrets, or repo files.
- Verify `/etc/fa/keys/provisioner-sa-key.json` is `root:deploy` or stricter
  with mode `0400` or `0440`.
- Verify `/etc/fa/keys/runtime-sa-key.json` is `root:deploy` or stricter with
  mode `0440`.
- Verify the services container mounts the runtime key read-only at
  `/run/secrets/fa-runtime-sa-key.json`.
- Rotate keys before first production launch, at least quarterly, and after any
  suspected exposure.
- Revoke old key versions after replacement deploy and smoke tests pass.

## Bootstrap GCP Data Plane

```bash
scripts/bootstrap/bootstrap-gcp-data-plane.sh
scripts/bootstrap/bootstrap-gcp-data-plane.sh --apply
scripts/bootstrap/bootstrap-gcp-data-plane.sh --migrate
```

The script pins the dedicated service account and project before running
`gcloud`, Terraform, or migrations.

## Production Deploy and Edge

Use the [Home Dev runbook](home-dev-prod-cutover.md) for cutover and the
[deploy skill](../../.codex/skills/deploy/SKILL.md) for normal activation. No
Hetzner or nginx deployment is active. The GitHub push webhook accepts only
validated main pushes. The public verification workflow is read-only and
checks the direct apex against its exact merged SHA and successful push CI.

For the host-level FA Caddy site, render the full checked-in production fragment
instead of splicing snippets. The old
`scripts/dev-host/caddy/fishing-assistant-observability.Caddyfile` is superseded
by the unified route wiring; the same direct webhook route is preserved.

## Chat Provider Rollout Checks

The default chat provider is OpenRouter. Before validating a deployment that
changes the chat model catalog or the default setting, run pending migrations
from the deployed clone so `fa_chat_runtime_settings/chat-model` is reset away
from retired model IDs:

```bash
direnv exec . pnpm run migrate
direnv exec . pnpm run migrate:status
```

For DEV first, then PROD only after DEV passes:

- Confirm the runtime env contains `FA_OPENROUTER_APP_API_KEY`; do not print
  or commit the value.
- Confirm the runtime env contains `FA_MINIMAX_APP_API_KEY`; do not print or
  commit the value.
- Confirm any local/admin OpenRouter key needed for dashboard administration is
  sourced from the trusted shell, such as the operator zsh profile, without
  echoing the secret.
- Validate the OpenRouter catalog models in the OpenRouter dashboard before
  rollout.
- Validate `MiniMax-M3` with the direct MiniMax key before switching the admin
  provider flag to MiniMax.
- Confirm `FA_OPENROUTER_PROVIDER_SORT=throughput` is present when the runtime
  should prefer throughput-first OpenRouter provider routing.
- Confirm OpenRouter credits and spend limits are acceptable for the expected
  chat volume.
- Confirm the app name/site headers remain configured if the account currently
  uses them.
- Use the admin runtime diagnostics route to confirm the active model resolves
  to `deepseek/deepseek-v4-flash` on `openrouter`; diagnostics must not expose
  secrets.
- Keep rollback ready through the admin settings route to
  `openrouter:minimax/minimax-m3` or `minimax:MiniMax-M3`.
- Ask one normal fishing question, one question where the Knowledge Base lacks
  information, and one citation-heavy question.
- Confirm streaming completes, citations render, usage tracking records
  `deepseek/deepseek-v4-flash`, and logs show no JSON parse or repair-loop
  failures.
- Confirm the OpenRouter usage dashboard shows expected model traffic and no
  unexpected spend spike.

## Firestore Backups

Start an export:

```bash
scripts/ops/export-firestore-backup.sh
```

Target:

```text
gs://<firestore-backup-bucket>/exports/<timestamp>
```

Run restore drills in a non-production database or project and document the
exact restore command used.

## Rollback

Keep the last verified Home Dev SHA. Pause the FA deploy webhook, verify the
candidate is on main, and prepare and activate it using the Home Dev driver.
Repeat version, four API health checks and the protected API and webhook
checks. If the apex is already published, retain the Home Dev DNS and tunnel
path; never point the site back to the retired origin.
