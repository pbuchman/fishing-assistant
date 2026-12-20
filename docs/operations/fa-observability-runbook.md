# FA Observability Runbook

> Historical reference only. Home Dev runs logs only. Do not provision alerts, probes or the router.

For the only production deployment, follow the
[Home Dev PROD monitoring rollout](fa-home-prod-monitoring.md).
The older DEV bootstrap and Hetzner sections below are historical recovery
and configuration references, not deployment instructions for PROD.

Fishing Assistant uses Grafana Cloud Loki for central logs, Grafana
Alerting for alert rules, Grafana Alloy on hosts for collection, and
`fa-alert-router` for safe alert automation.

The alert-router creates GitHub investigation issues only. It does not edit
code, run Codex, deploy, or mutate production state.

## Grafana Cloud Setup

Checklist:

- Create or select the FA Grafana Cloud stack.
- Create a Loki write token for Alloy.
- Record the Loki push URL, username, and token.
- Record the Grafana instance URL.
- Record the Loki datasource UID used by alert rules.
- Configure alert rules from `scripts/observability/grafana/alert-rules.yml`.
- Configure the webhook contact point from
  `scripts/observability/grafana/contact-points.yml`.
- Configure notification routing from
  `scripts/observability/grafana/notification-policies.yml`.

Grafana Cloud does not consume these files directly. Treat the checked-in
Grafana files as source templates for manual import, API provisioning, or a
future Terraform workflow.

## Secrets And Values

DEV values live in ignored local env files, usually `/etc/fa/observability.env`
for Alloy and alert-router plus `.env.dev.local` for local app/runtime work.

PROD observability values are loaded from GCP Secret Manager by the Hetzner
deploy/provisioning path.

Secret values:

```text
FA_GRAFANA_LOKI_URL
FA_GRAFANA_LOKI_USERNAME
FA_GRAFANA_LOKI_TOKEN
FA_ALERT_ROUTER_WEBHOOK_SECRET
FA_ALERT_ROUTER_GITHUB_TOKEN
```

Non-secret values:

```text
FA_GRAFANA_INSTANCE_URL
FA_GRAFANA_LOKI_DATASOURCE_UID
FA_ALERT_ROUTER_WEBHOOK_URL
FA_ALERT_ROUTER_GITHUB_REPOSITORY=pbuchman/fishing-assistant
FA_LOG_LEVEL=info
```

The Grafana webhook contact point must call `/alerts/grafana` with:

```text
X-FA-Alert-Secret: <FA_ALERT_ROUTER_WEBHOOK_SECRET>
```

## Read Access For Incident Debugging

Codex and trusted operators may query central Grafana Cloud Loki directly for
incident debugging with the checked-in `grafana-logs` skill. This access is
read-only and separate from the Alloy write triplet.

Read credential names:

```text
FA_GRAFANA_LOKI_READ_URL
FA_GRAFANA_LOKI_READ_USERNAME
FA_GRAFANA_LOKI_READ_TOKEN
```

Create the Grafana Cloud token with Loki `logs:read` only. Where Grafana Cloud
LBAC is available, constrain it to the FA labels:

```logql
{app="fishing-assistant", env=~"dev|prod"}
```

The read triplet is operator/Codex-only. Do not render it into
`/etc/fa/observability.env`, systemd units, Alloy configs, alert-router
runtime env, deployed app runtime env, or deployed provisioner/runtime GCP
identities. PROD and DEV services only need the existing write triplet and
alert-router secrets.

Where the read values belong:

- Grafana Cloud stack: a Loki token/access policy with `logs:read`, and LBAC
  `{app="fishing-assistant", env=~"dev|prod"}` where supported.
- GCP Secret Manager project from `FA_GCP_PROJECT_ID`: secrets named
  `FA_GRAFANA_LOKI_READ_URL`, `FA_GRAFANA_LOKI_READ_USERNAME`, and
  `FA_GRAFANA_LOKI_READ_TOKEN`, each with a latest version.
- Trusted local operator/Codex shell: either all three env vars loaded directly,
  or `FA_GCP_ADMIN_KEY_FILE` set to the local admin key so the helper can read
  the pinned Secret Manager fallback.

Presence-only checks from a trusted local shell:

```bash
direnv exec . node -e "for (const name of ['FA_GRAFANA_LOKI_READ_URL','FA_GRAFANA_LOKI_READ_USERNAME','FA_GRAFANA_LOKI_READ_TOKEN']) console.log(name + '=' + (process.env[name] ? 'present' : 'missing'))"

CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE="$FA_GCP_ADMIN_KEY_FILE" \
  gcloud --project "$FA_GCP_PROJECT_ID" secrets list \
  --filter='name~FA_GRAFANA_LOKI_READ' \
  --format='value(name)'
```

Smoke read access from a trusted local shell:

```bash
node .codex/skills/grafana-logs/scripts/query-loki.mjs \
  --env dev \
  --since 15m \
  --limit 5
```

Expected: the helper reports stream and entry counts plus bounded redacted log
lines, or a clear no-results/auth failure. It must not print raw prompts,
provider payloads, Knowledge Base snippets, authorization headers, or Grafana
tokens.

Rotate the read token independently from the Alloy write token:

1. Create a replacement Grafana Cloud token with `logs:read` and the same LBAC
   constraint.
2. Update the ignored local env file or the three GCP Secret Manager values
   used by Codex/operator shells.
3. Re-run the smoke query above for `dev` and `prod` as needed.
4. Revoke the old read token after successful smoke checks.

## Install On DEV

Create `/etc/fa/observability.env` with the Loki and alert-router values and
ensure `acl` is installed on Home Dev. Use Bash for the following commands.

In a trusted checkout, use the full commit SHA you reviewed. Transfer the
archive to Home Dev and record its SHA-256 separately from the target checkout.

```bash
read -r -p 'Reviewed commit SHA: ' fa_revision
fa_archive="fa-alloy-dev-${fa_revision}.tar"
git archive --format=tar --output="$fa_archive" "$fa_revision" \
  scripts/observability scripts/dev-host/fa-alert-router.service
shasum -a 256 "$fa_archive"
scp "$fa_archive" home-dev:
```

On Home Dev, use that recorded SHA-256 and the actual absolute DEV PM2 log
directory. Leave `fa_options=()` to install Alloy alone. Set
`fa_options=(--with-alert-router)` to also install the alert router once its
entry point is present in the DEV deploy clone.

```bash
read -r -p 'Reviewed commit SHA: ' fa_revision
read -r -p 'Approved archive SHA-256: ' fa_digest
read -r -p 'Absolute DEV PM2 log directory: ' fa_pm2_logs
fa_archive="$HOME/fa-alloy-dev-${fa_revision}.tar"
fa_options=()

sudo /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin /bin/bash -ceu '
  [[ $1 =~ ^[0-9a-f]{64}$ && $2 =~ ^[0-9a-f]{40}$ ]]
  umask 077
  stage=$(mktemp -d /var/lib/fa-observability-install.XXXXXXXX)
  trap '\''rm -rf -- "$stage"'\'' EXIT
  cat > "$stage/release.tar"
  printf "%s  %s\n" "$1" "$stage/release.tar" | sha256sum --check
  mkdir "$stage/release"
  tar --extract --no-same-owner --no-same-permissions \
    --file "$stage/release.tar" --directory "$stage/release"
  /bin/bash "$stage/release/scripts/observability/install-alloy.sh" \
    --environment dev --host dev-host --sha "$2" --pm2-log-dir "$3" "${@:4}"
' fa-observability "$fa_digest" "$fa_revision" "$fa_pm2_logs" "${fa_options[@]}" < "$fa_archive"
```

The privileged command takes one copy of the archive into a root-owned
directory and verifies that copy before extracting and running the installer,
configuration renderer and setup helpers. Use the same procedure for upgrades.

DEV runs Alloy as the dedicated `fa-alloy` user with read access to the PM2
log directory and the `fa-dev` journal namespace. The webhook handler and the
alert router write to this namespace. The reader's mount namespace exposes
only that journal. Its account has no supplementary journal or Docker group.
Read new unit logs with `journalctl --namespace=fa-dev -u fa-alert-router`
or `-u fa-webhook-handler`. Earlier logs retain their original journal.
Its state is under `/var/lib/fa-alloy`. The first upgrade copies the existing
DEV file and journal cursors while the collector is stopped. The generic
Docker daemon socket is inaccessible to this reader.
The first namespace cutover restarts the active sources. Wait for any active
deployment to finish. The installer preserves the Alloy state directory.

The DEV public Caddy site lives outside this repository. Copy or merge
`scripts/dev-host/caddy/fishing-assistant-observability.Caddyfile`
into the host-level FA Caddy site. The snippet must be placed before the
frontend fallback so `/healthz` returns `ok` at the edge and `/alerts/grafana`
proxies to `127.0.0.1:9002`.

## DEV Smoke

Load the local observability values without printing secrets:

```bash
set -a
. /etc/fa/observability.env
set +a
```

Verify local services:

```bash
sudo systemctl status fa-alloy --no-pager
sudo systemctl status fa-alert-router --no-pager
curl --fail --silent --show-error http://127.0.0.1:9002/health
```

Verify public DEV routes:

```bash
curl --fail --silent --show-error https://dev.fishing-assistant.online/healthz
curl --silent --show-error --output /dev/null --write-out '%{http_code}\n' \
  -H "Content-Type: application/json" \
  --data '{"status":"resolved","alerts":[]}' \
  https://dev.fishing-assistant.online/alerts/grafana
curl --fail --silent --show-error \
  -H "X-FA-Alert-Secret: ${FA_ALERT_ROUTER_WEBHOOK_SECRET}" \
  -H "Content-Type: application/json" \
  --data '{"status":"resolved","alerts":[]}' \
  https://dev.fishing-assistant.online/alerts/grafana
```

Expected: `/healthz` returns `ok`, missing alert secret returns `401`, and the
configured secret returns accepted JSON with zero created alerts for the no-op
payload.

In Grafana Explore:

```logql
{app="fishing-assistant", env="dev"}
{app="fishing-assistant", env="dev", service="alert-router", source="journald"}
```

Expected: fresh DEV PM2, webhook, Alloy, or alert-router log lines appear.

## Install On PROD

GitHub Actions production deploy loads `/etc/fa/observability.env` from Secret
Manager and installs `fa-alloy` plus `fa-alert-router`.

For manual repair or rerun on the Hetzner host:

```bash
cd /opt/fishing-assistant/current
sudo FA_ENVIRONMENT=prod scripts/hetzner/load-observability-env.sh
sudo FA_ENVIRONMENT=prod scripts/hetzner/install-observability.sh --sha "$(git rev-parse HEAD)"
```

To include the alert-router systemd unit:

```bash
sudo FA_ENVIRONMENT=prod scripts/hetzner/install-observability.sh --sha "$(git rev-parse HEAD)" --with-alert-router
```

The PROD nginx config proxies exactly `/alerts/grafana` to `127.0.0.1:9002`.
It must not expose broader `/alerts/*` paths.

## PROD Smoke

Before rollout, verify checked-in PROD routing and observability assumptions:

```bash
pnpm run verify:prod-runtime
```

After applying PROD secrets and install scripts on the Hetzner host:

```bash
ssh "$FA_HETZNER_PROD_HOST" 'docker ps --filter name=fa-services && sudo systemctl status fa-alloy --no-pager'
ssh "$FA_HETZNER_PROD_HOST" 'sudo systemctl status fa-alert-router --no-pager'
ssh "$FA_HETZNER_PROD_HOST" 'sudo test -r /var/log/nginx/access.log && sudo test -r /var/log/nginx/error.log'
```

From a trusted shell with `FA_ALERT_ROUTER_WEBHOOK_SECRET` loaded:

```bash
curl --silent --show-error --output /dev/null --write-out '%{http_code}\n' \
  --resolve "fishing-assistant.online:443:${FA_HETZNER_PROD_HOST}" \
  -H "Content-Type: application/json" \
  --data '{"status":"resolved","alerts":[]}' \
  https://fishing-assistant.online/alerts/grafana
curl --fail --silent --show-error \
  --resolve "fishing-assistant.online:443:${FA_HETZNER_PROD_HOST}" \
  -H "X-FA-Alert-Secret: ${FA_ALERT_ROUTER_WEBHOOK_SECRET}" \
  -H "Content-Type: application/json" \
  --data '{"status":"resolved","alerts":[]}' \
  https://fishing-assistant.online/alerts/grafana
```

Expected: missing alert secret returns `401`, and the configured secret returns
accepted JSON with zero created alerts for the no-op payload.

In Grafana Explore:

```logql
{app="fishing-assistant", env="prod", source="docker"}
{app="fishing-assistant", env="prod", source="nginx"}
{app="fishing-assistant", env="prod", service="alert-router", source="journald"}
{app="fishing-assistant", env="prod", source="journald"} |= "deploy"
```

Expected: Docker service logs, nginx logs, alert-router logs, and deploy
journald logs appear for PROD.

## Alert-Router Smoke Payload

The public webhook path is:

```text
DEV:  https://dev.fishing-assistant.online/alerts/grafana
PROD: https://fishing-assistant.online/alerts/grafana
```

Requests without `X-FA-Alert-Secret` must return `401`.

Sample local payload:

```bash
curl -i http://127.0.0.1:9002/alerts/grafana \
  -H "content-type: application/json" \
  -H "X-FA-Alert-Secret: ${FA_ALERT_ROUTER_WEBHOOK_SECRET}" \
  --data '{
    "status": "firing",
    "alerts": [
      {
        "status": "firing",
        "fingerprint": "manual-smoke",
        "labels": {
          "alertname": "Manual Smoke",
          "service": "alert-router",
          "env": "dev",
          "severity": "info"
        },
        "annotations": {
          "summary": "manual alert-router smoke",
          "loki_query": "{app=\"fishing-assistant\", service=\"alert-router\"}",
          "runbook_url": "https://github.com/pbuchman/fishing-assistant/blob/main/docs/operations/fa-observability-runbook.md"
        }
      }
    ]
  }'
```

Expected: `202` and a GitHub investigation issue or deduped response.

## Handling Generated Issues

For a generated issue:

1. Open the linked Grafana rule or panel.
2. Run the Loki query from the issue body.
3. Check the deployment SHA and `service`/`env` labels.
4. Decide whether it is an incident, a known transient, or a noisy rule.
5. Close the issue only after the alert resolves or the rule is corrected.

Resolved Grafana alerts comment on the existing issue when the fingerprint is
known to the router.

## Rollback

Disable the router if it is noisy or misconfigured:

```bash
sudo systemctl disable --now fa-alert-router
```

Disable Alloy collection separately:

```bash
sudo systemctl disable --now fa-alloy
```

Re-enable after correcting config:

```bash
sudo systemctl enable --now fa-alloy
sudo systemctl enable --now fa-alert-router
```

## Secret Rotation

Rotate Loki credentials:

1. Create a new Grafana Cloud Loki token.
2. Update DEV `/etc/fa/observability.env`.
3. Update PROD Secret Manager values.
4. Restart `fa-alloy`.
5. Verify DEV and PROD LogQL queries receive fresh logs.
6. Revoke the old Loki token.

Rotate alert-router webhook secret:

1. Generate a new `FA_ALERT_ROUTER_WEBHOOK_SECRET`.
2. Update DEV `/etc/fa/observability.env`.
3. Update PROD Secret Manager.
4. Update the Grafana webhook contact point header.
5. Restart `fa-alert-router`.
6. Smoke test old secret fails and new secret succeeds.

Rotate GitHub token:

1. Create a new token with issue creation/comment permissions for
   `pbuchman/fishing-assistant`.
2. Update DEV `/etc/fa/observability.env`.
3. Update PROD Secret Manager.
4. Restart `fa-alert-router`.
5. Send the sample payload and verify issue creation.

## Alert incident identity on Home Dev

Real Grafana events carry a fingerprint and `startsAt`. The router treats that
pair as one incident even if Grafana repeats the firing after the historical
15-minute window. A later incident with the same labels and a later
`startsAt` gets its own issue. A resolved receipt updates the matching issue
once. Test or legacy payloads without a valid start use the bounded legacy
fingerprint window.

Use the reviewed Home Dev systemd unit with its owner-only incident state.
The router records an intent before writing to GitHub and commits the receipt
afterward. The file and the destination directory are synchronized before a
GitHub write. No credentials or webhook bodies are stored. GitHub writes
have a 10-second deadline through response-body read. If the result is
uncertain (including timeout), the pending incident returns HTTP 503 even
after restart and the router does not repeat the write. Other incidents in
the batch still run.

A privileged operator can reconcile a pending record. Stop the router before
editing state and preserve an owner-only backup. For `pending: "create"`, verify
the exact `<!-- fa-alert-create:<marker> -->` in the matching repository issue,
then add its positive `issueNumber` to the record. For `pending: "resolve"`,
verify the exact `<!-- fa-alert-resolve:<marker> -->` in a comment on the recorded
issue, then set `resolved: true`. Only after verification remove the record's
`pending` and `marker` fields, keep the same key and `lastActiveAt`, and restart
with the state owner and mode 0600 preserved.

An exact marker match in the router journal event `fa_alert_intent_not_durable`
instead certifies the directory sync failed after the rename and the router
did not call GitHub for that intent. After fixing the storage problem, the
operator may remove only that pending create record or, for a pending resolve,
remove only its `pending` and `marker` fields without setting `resolved`.
The generic `fa_alert_delivery_failed` event or an absent marker in GitHub is
not proof that no write occurred. Without positive evidence, leave the state
pending and investigate. Keep this journal during rollback and do not run a
router that ignores pending records while they remain unresolved.
