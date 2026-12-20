# Home Dev production logs

Only forward logs to Loki. Keep Grafana alert rules paused. Do not install
the router, heartbeat, synthetic probes or any legacy monitoring bundle.
The Caddy fragment returns 404 for the retired alert endpoint.

Render from the approved release with the existing absolute PM2 log directory.

```bash
node scripts/observability/render-alloy-config.mjs --environment prod --host home-dev --pm2-log-dir "$FA_PM2_LOG_DIR" --output "$candidate"
alloy validate "$candidate"
```

Preserve the existing Alloy service, storage, journal namespace and protected Loki
credentials. Back up and atomically replace only the FA Alloy configuration.
Restart fa-alloy and check readiness on loopback port 12346. Confirm new entries
in Loki with `{app="fishing-assistant", env="prod", host="home-dev"}`.
Historical entries retain their original labels. Restore the saved config and
restart the reader if validation or delivery fails.
