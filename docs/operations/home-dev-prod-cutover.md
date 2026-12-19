# Fishing Assistant on Home Dev

The standalone Fishing Assistant has one deployed runtime. The host is named
`home-dev`; the public origin is `https://fishing-assistant.online`. The old
`dev.fishing-assistant.online` hostname is a compatibility alias to the same
listeners during the cutover. It does not represent a second environment.
Do not start a Hetzner deployment or change the Firestore/Auth0 identity.

## Stage the production hostname without publishing it

1. Confirm the current public version and all four public API health endpoints
   on the legacy alias. Record the current deployed SHA and the exact
   FA-specific Caddy fragment. Check the GitHub push hook and live tunnel
   inventory. Before merging a change that must not trigger immediate deploy,
   stop the existing FA deployment webhook through its approved operator path.
2. On the existing Auth0 SPA, add only the exact production callback
   `https://fishing-assistant.online/app#/auth/callback`, logout URL
   `https://fishing-assistant.online/#/home` and Web Origin
   `https://fishing-assistant.online`. Keep the old and local entries while they
   are in use. Do not enable legacy Cross-Origin Authentication for this app.
3. Render the fragment from the reviewed, merged FA checkout:
   `node scripts/dev-host/render-home-prod-caddy.mjs > reviewed-fa.caddy`.
   Inspect the fragment and its SHA-256 before copying it. The two HTTP host
   declarations are internal to Cloudflare Tunnel; public TLS terminates at the
   edge. Both share the generated application routes; webhook requests are
   proxied directly with their unchanged method and path.
4. The Home Dev operator backs up the existing **FA-specific** fragment to an
   owner-only directory outside Caddy imports. Replace that fragment in place
   with the reviewed output, preserving its owner/group/mode. Do not add a
   second block matching the existing alias or touch any other application.
   Run `sudo -u caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile`
   before `sudo systemctl reload caddy`. On validation/reload failure, restore
   the exact prior FA fragment and revalidate. Do not remove the backup until
   acceptance. Probe both Host headers directly at the Home Dev loopback
   listener; the apex must pass before publishing it. Verify the default
   catchall and unrelated routes did not change.

## Publish and verify the endpoint

1. The Home Dev Terraform owner first reconciles authoritative state and current
   provider inventory, including the existing apex DNS record and retained
   routes. Prepare the scoped, reviewed plan with the apex ingress in the
   current tunnel. Preserve the proxied apex 302 until its DNS can only reach
   the verified Home Dev tunnel, then disable the obsolete redirect, without
   exposing the previous origin at any point.
2. On public HTTPS verify `/`, `/version.json`, four API health endpoints,
   anonymous denial on `/api/users/me`, and the block on internal routes.
   Log in through the existing SPA and read an existing record without
   mutating data. Run the existing auth preflight for both origins.
3. Confirm `POST /alerts/grafana` on the apex returns 401 without a secret and
   202 with the approved secret and a no-op payload, neither via 3xx. Keep the
   secret inside protected runtime tooling. Only then run the scoped alert
   acceptance test with the normal Grafana route.
4. Preserve old URLs via the same runtime until their callers have migrated.
   Move the existing GitHub push hook to the direct apex `/webhook`, with the
   same HMAC secret. Check its accepted delivery and final activated SHA
   separately. HTTP 202 is a queue receipt, not activation.
5. The public origin and the four health checks must match the new deployment
   configuration when activating the accepted main SHA. Never activate an
   unreviewed branch or run the retired host path. After publishing, rollback
   must retain Home Dev routing, never restore an old origin IP.

## Select the canonical production profile

Leave the existing Home Dev deployment file in place during the Caddy/Tunnel
stage; keeping its historical name avoids copying credentials or creating a
second environment. Set the profile only after public HTTPS serves the apex
directly and Auth0 preflights pass. Have the deployment owner back up the
protected file preserving mode/ownership, then update only these three
non-secret settings in the existing file:

```dotenv
FA_ENVIRONMENT=prod
FA_PUBLIC_ORIGIN=https://fishing-assistant.online
FA_WEB_APP_URL=https://fishing-assistant.online
```

Check the effective config through `direnv exec . node scripts/dev-setup.mjs
--home-dev-origin` from the exact merged Home Dev checkout. It must output
only the exact production origin, not credentials. The deploy driver rejects a
different host, branch or source and will not select an unapproved origin.
Prepare the verified merged SHA **after** updating the config, then activate
and verify the public release. The activation gate rejects an artifact
prepared under the legacy profile. Treat the older filename as an
implementation detail, not a second runtime. If rolling back to code that
predates this profile, restore the prior protected FA file as well and use the
working Home Dev routing, never the original public IP.
