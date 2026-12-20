# FA Grafana Alert Templates

> Historical reference only. Home Dev runs logs only. Do not provision alerts, probes or the router.

These files are source templates for the Fishing Assistant Grafana alerting setup.

Production Home Dev uses
[the monitored rollout](../../../docs/operations/fa-home-prod-monitoring.md)
and `home-prod-monitoring.json`. Render the manifest and scripted check before
review and apply changes only to this FA folder and routing labels.

The older alert-rule, contact and policy files are historical reference, not a
production import. In particular do not replace the shared policy tree using
`notification-policies.yml`. Grafana Cloud does not consume file provisioning
directly.

`dashboard-fa-logs.json` is the source dashboard definition for the
`Fishing Assistant Logs` dashboard in the shared Grafana Cloud stack.

Keep webhook URLs, datasource UIDs, and shared secrets as placeholders. Do not commit rendered files with live Grafana URLs, API tokens, webhook secrets, or contact-point secrets.

Expected placeholders:

- `${FA_GRAFANA_LOKI_DATASOURCE_UID}`
- `${FA_ALERT_ROUTER_WEBHOOK_URL}`
- `${FA_ALERT_ROUTER_WEBHOOK_SECRET}`
