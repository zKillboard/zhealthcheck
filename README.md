# zhealthcheck

Keeps Cloudflare DNS pointed at healthy zKillboard backends, preferring servers
that are not the MongoDB primary. Requires Node.js 26; no external dependencies.

## Run

Copy `.env.example` to `.env`, fill in your settings, then:

```sh
nvm use
npm start
```

Run one supervised process per DNS name. It runs continuously, pausing 10 seconds
between cycles by default. Stop it with Ctrl-C or SIGTERM.

For Docker, build with the included `Dockerfile` and supply settings through the
container environment. It uses Node 26 and needs no dependency install. This is
a background worker with no HTTP listener; disable HTTP healthchecks in Coolify
and run one instance.

## Settings

Environment variables take precedence over `.env`.

| Variable | Purpose |
| --- | --- |
| `CF_API_TOKEN` | Cloudflare token with DNS edit access to the zone |
| `CF_ZONE_ID` | Cloudflare zone ID |
| `CF_RECORD_NAME` | Exact DNS name whose A records are managed |
| `servers` | JSON array of unique `{ "name": "...", "ip": "..." }` IPv4 backends |
| `spoof_host` | HTTP Host header and TLS SNI hostname |
| `health_check_url` | HTTPS URL providing the port, path, and query for probes |
| `interval_seconds` | Pause after each cycle; defaults to `10` |
| `WEBHOOK_URL` | Optional Discord-compatible notification endpoint |

## Behavior

- Probes each IP directly with the configured Host and SNI. Health requires HTTP
  200. When JSON includes `systemActive`, its value must be boolean `true`; any
  other explicit value marks the backend unhealthy immediately and removes it from
  DNS in the same cycle, even without a healthy replacement. It stays excluded
  until a successful probe. A missing `systemActive` field (including plain HTTP
  200 pages) preserves the usual HTTP status behavior. `"isMongoPrimary": true`
  identifies a primary.
- For ordinary HTTP or network errors, three consecutive failures mark a healthy
  backend unhealthy. Removal waits another 30 seconds. An initial failed probe starts the same grace period;
  a successful probe restores health immediately.
- Uses all healthy non-primary servers, falling back to healthy primaries.
- Adds replacements before removing records. Removal requires a healthy preferred
  backend to be assigned, except for inactive backends. If all servers are down,
  only inactive backends are removed.
- Manages only configured IPs at the configured DNS name. New records are proxied
  A records with TTL 300.
- Fetches fresh DNS on startup, health or primary-role changes, grace-period
  expiry, and every five minutes to correct drift. Cloudflare failures retry
  next health cycle. DNS requests are skipped while all servers are down unless
  a backend is inactive.
- Every log line has an ISO UTC timestamp. Failed probes log their reason and
  consecutive failure count. Health changes, DNS changes, and
  all-down/recovery alerts go to the optional webhook after DNS work, in one
  message per cycle capped at 2,000 characters. Failed webhooks are logged.

Timeouts: probes 3 seconds, Cloudflare requests 10 seconds, webhooks 5 seconds.
Probes allow self-signed certificates and do not follow redirects. Health state
resets on restart. Cycles never overlap; the interval follows completion of each cycle.
