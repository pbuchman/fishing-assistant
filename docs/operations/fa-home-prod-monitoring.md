# Fishing Assistant monitoring on Home Dev

This is the rollout source for the standalone app at
`https://fishing-assistant.online`. The current `fa-dev` journal namespace and
PM2 paths are implementation names; do not create a second runtime or
rename the namespace. Do not run either historical PROD installer.

## Gate the rollout

1. Finish the [domain and deployment cutover](home-dev-prod-cutover.md). Verify
   the direct apex, the exact approved release, all four API health checks,
   and the alert router's durable state and live Grafana delivery. Do not start
   an alert or public probe against the redirecting apex. Keep the narrow
   old-alert silence until the replacement passes the end-to-end gates.
2. Record current Grafana rules and their state, exact contact and FA route,
   Cloudflare alert-path request baseline, authorized operator, and existing
   Alloy config hash, ingress and positions. Leave existing credentials,
   drop-ins, service users, journal access and other projects unchanged.
3. Use only a reviewed, merged SHA and root-owned staging. Render the new
   config with the actual retained absolute PM2 logs path:

   ```bash
   node scripts/observability/render-alloy-config.mjs --environment prod \
     --host home-dev --pm2-log-dir "$FA_PM2_LOG_DIR" --output reviewed-fa-prod.alloy
   ```

   The production renderer keeps PM2 and the current namespaced journal
   selectors; it labels them `app=fishing-assistant, env=prod, host=home-dev`.
   Validate the rendered file with the installed Alloy binary and the two
   heartbeat units with `systemd-analyze verify`. No package install, group
   change, Docker access, nginx, journal widening, secret duplication or
   router restart is needed for this monitoring update.

## Stage and prove the signals

1. The Home Dev operator backs up the exact existing `/etc/fa/alloy/fa.alloy`
   and records any prior copies of the two new unit names. Refuse an
   unexpected existing unit or symlink. Stage only that configuration and
   `fa-alloy-heartbeat.service` / `fa-alloy-heartbeat.timer` from the exact
   release. Preserve active Alloy drop-ins, config permissions and cursor
   state. With separate production approval, reload the unit definitions,
   restart only `fa-alloy` to read the new config and start only the FA
   heartbeat timer. Confirm Alloy readiness, bounded push counters and a
   fresh normal PM2 event plus two timer records in Loki. The heartbeat sends
   only a constant line and does not rely on user traffic.
2. Render the manifest and check source using the exact reviewed public origin:

   ```bash
   node scripts/observability/render-home-prod-monitoring.mjs manifest > reviewed-monitoring.json
   node scripts/observability/render-home-prod-monitoring.mjs app-probe > reviewed-app-probe.js
   ```

   Configure only the two checks in
   [home-prod-monitoring.json](../../scripts/observability/grafana/home-prod-monitoring.json)
   using one existing public probe location. Confirm workspace usage and
   the Synthetic Monitoring calculator first. At one probe and less than one
   minute per check, the two checks together are at most 66,960 API executions
   in a 31-day month. Do not activate if the workspace's free allowance is
   insufficient; no upgrades or new paid resources. The app probe checks the
   actual web shell, version and all four APIs without following redirects.
   The alert-endpoint probe is an HTTP check: POST, no credential, Require
   SSL, valid status 401, Follow redirects off and a body regex with
   **Invert match** enabled so a non-matching body fails. It cannot create
   an issue. The current stack shows the Synthetic Monitoring setup
   screen; do not make a check until the no-paid onboarding and these
   options have been confirmed in the live form.

3. Observe real `probe_success` from both check job/instance pairs in Mimir
   before adding alerts. Prove the Loki numeric expressions in Explore,
   using redacted aggregates only. The heartbeat expression yields zero
   for healthy delivery, not for mere user silence. The 5xx rule counts
   at least three real PM2 responses in five minutes; a lone 5xx, a 401 or an
   unrelated error message does not count towards notification.

## Route only this application

Use the JSON as a rule-by-rule change specification, not a notification-policy
tree import. Resolve data source IDs in the current stack. Enter instant
queries with Grafana Math conditions; preserve the listed pending periods.
Use the common manifest labels plus each rule's `service`, `severity` and
`fa_delivery` (the rule's `delivery` value).
Use **Normal** for a missing fresh public-probe sample, not a public-outage
claim; the remaining rules have explicit numeric healthy results. **Keep Last
State** on execution errors; diagnose a data source failure separately.

- Use the **existing** Grafana-to-router contact for the exact
  `app=fishing-assistant, env=prod, fa_delivery=router` child route. Do not
  change a global policy, another project's route or the webhook secret.
- The single `FA Alert Delivery Failed` rule uses the distinct direct
  `fa-prod-operator-email` contact with the verified owner. Never route this
  rule to the router. It covers the safe authenticated-handler 503 marker
  (including failed GitHub deliveries), external loss of the router's direct
  anonymous response, and the managed Grafana **sender** delivery history.
  For query C choose the existing alert-state-history Loki data source,
  not the application log data source. Its `notify-history-events` stream
  reports the receiver, integration and error independently of the router.
  Match the exact four normal PROD rule UIDs (any within a notification),
  excluding the independent email rule. A sender error such as a contact
  401/403 or upstream 404, or a delivery to an unexpected contact or
  integration, is actionable even when no router 503 was possible.
  Confirm the rule evaluator can query this data source. A paused or muted
  rule, unmatched route or receiver that produces no delivery attempt has
  no sender event. This query also cannot distinguish a false success from
  an incorrect URL under the same contact name. Zero is not evidence that
  those paths are configured.
  Verify route preview and a real authenticated firing/recovery receipt.
  No email delivery is assumed before its first verified receipt.
- Leave generic 1-error/quiet/nginx rules out of active paging. Keep usage,
  auth and knowledge diagnostics in Loki and the existing dashboard; keep
  the confirmed deploy-failure signal from the actual deployment queue.
  Update only the FA Logs dashboard defaults/panels; keep unrelated folders.

Create these rules paused. Before enabling, verify healthy queries and
preview the evaluated routing for each exact label set. One limited
firing/repeat/resolved test on the final router route must yield one issue and
one resolved comment; close only the synthetic issue. Separately test the
independent email using a controlled signal, not a Cloudflare, Grafana or
GitHub production outage. Use an isolated probe failure, isolated absent
heartbeat, isolated sender-error and wrong-contact fixtures, and isolated
0/1/3 5xx fixtures; do not turn off production to create them. Keep the
old exact-silence active until replacements work, then disable
the obsolete rule so no firing source remains before removing the silence.
Observe at least 30 minutes from the last material change/removal. Record
Grafana delivery receipts plus Cloudflare counts, not simply silence.

## Roll back only FA monitoring

If labels, reachability or delivery regress, pause only the new FA rules and
checks, remove only the approved FA route change and restore the previous
FA dashboard as applicable. Stop/disable the new heartbeat timer. Restore
the backed-up Alloy config and restart only Alloy; retain its cursors, scope
and credentials. Emptying the router journal or changing DNS is not a
monitoring rollback. Keep the narrow old FKA silence if that alert can still
fire and re-verify the unaffected app and monitoring paths.
