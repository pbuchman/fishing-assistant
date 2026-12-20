# Fishing Assistant on Home Dev

The standalone Fishing Assistant has one deployed runtime. The host is named
`home-dev`; the public origin is `https://fishing-assistant.online`.

## Public routing

Keep only the apex origin in Auth0 for this deployment. Preserve local development
origins. Use the apex for the GitHub push webhook at `/webhook`. Never republish
the retired alias or enable the old redirect.

Render with `node scripts/dev-host/render-home-prod-caddy.mjs` from the merged
revision. Back up the FA fragment outside imports, replace only that fragment
preserving ownership and mode, validate the full configuration as caddy, and
reload Caddy. Restore the backup on validation or reload failure. Check the
apex with `node scripts/dev-host/verify-home-prod-public.mjs "$sha"` and verify
the old Host header cannot reach FA. Keep the apex DNS and tunnel ingress.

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
