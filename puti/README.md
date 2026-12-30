# Puti Portal

A read-only, fork-maintained deployment of [poteto/noodle](https://github.com/poteto/noodle)
for 欢喜OS/菩提. It serves the upstream noodle UI over a small Node adapter that turns
our `gh-hook` data directory into noodle's snapshot API.

## Why fork

We want to run noodle's UI on our own data (`/home/mk/gh-hook`) under Docker without
modifying upstream code, so we can rebase on upstream releases and still ship our
runtime. All custom code lives in `puti/`; the upstream tree is kept intact.

## What it is

- `puti/server.mjs` — 422-line read-only adapter (pure Node standard library, zero
  dependencies, no secrets). Paths/port are env-overridable.
- `puti/Dockerfile` — multi-stage build: builds upstream `ui/` with node:22-alpine,
  then copies only `dist/client` + `puti/server.mjs` into a non-root runtime image.
- `puti/docker-compose.yml` — runs the image on `127.0.0.1:18979` with the data root
  mounted read-only.

## Data mapping

| Source under `/data/gh-hook` | Snapshot result |
| --- | --- |
| `outbox/needs-cto/*.json` | one order per key with `status: "failed"` (`check_failed` / unknown → `runner_failed`, `execute_disabled`, `gate_blocked`) |
| `outbox/consumed/*.json` (via `actionFile`) | `completed` stage on the matching order |
| `outbox/archived/*.json` | archived (completed) historical action events, `category: "archived"` |
| `state/results.jsonl` | historical event feed, `category` from the recorded action |

`/healthz` reports `{ ok: true, orders }`, where `orders` is the number of `.json`
files in `outbox/needs-cto` (same as `ls /home/mk/gh-hook/outbox/needs-cto | wc -l`).

## Run with Docker

From the repository root:

```bash
docker compose -f puti/docker-compose.yml up -d --build
curl -s http://127.0.0.1:18979/healthz
```

The container binds `127.0.0.1:18979` on the host and listens on `8080` inside.
Check status with `docker compose -f puti/docker-compose.yml ps` or
`docker inspect --format '{{json .State.Health}}' puti-portal-local-portal-1`.

## Change the data root

The compose file mounts `/home/mk/gh-hook` at `/data/gh-hook:ro`. To use another
directory, edit the `volumes` entry, e.g.:

```yaml
volumes:
  - /path/to/other-gh-hook:/data/gh-hook:ro
```

Or pass env overrides directly with `docker run`: `KM_GH_ROOT` (default
`/data/gh-hook`), `KM_PORTAL_DIST` (default `/app/dist/client`), `KM_PORTAL_PORT`
(default `8080`), `KM_PORTAL_HOST` (default `127.0.0.1`; compose sets `0.0.0.0`).

## Read-only boundary

- The data volume is mounted `:ro`.
- The container root filesystem is `read_only: true` with a `tmpfs` at `/tmp`.
- The adapter only performs `readdir`/`stat`/`readFile`; `/api/control` always
  returns HTTP 405 and never writes.
- Runtime runs as uid/gid 1000 (`node`) so it can read the host `mk`-owned 0600 files
  without changing their permissions.
- No secrets or tokens are baked into the image or repository.

## Build notes

- The build stage uses `npm install --legacy-peer-deps`: plain `npm install` on
  node:22-alpine (npm 10.9) failed with `Cannot read properties of null (reading 'edgesOut')`.
- Compose sets `network_mode: bridge` because this host's Docker has exhausted its
  predefined address pools; the default bridge already exists.
- Compose maps the build context to `..` (repo root) since paths resolve relative to
  `puti/docker-compose.yml`.

## Rebasing on upstream

Upstream changes are kept separate from `puti/`:

```bash
git fetch upstream main
git rebase upstream/main puti-runtime
# resolve conflicts only if upstream touched files we don't own; puti/ should not conflict
git push --force-with-lease origin puti-runtime
```

Our commits only add `puti/` and `PUTI.md`, so upstream README/LICENSE/Go/UI changes
apply cleanly. Open PRs against `aihuanxi/puti-portal:main` from `puti-runtime`.
