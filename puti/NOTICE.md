# NOTICE

This directory contains a fork of [poteto/noodle](https://github.com/poteto/noodle),
licensed under the MIT License:

Copyright (c) 2026 Lauren Tan

The upstream LICENSE file is kept unchanged at the repository root.

## What we changed (puti/ only)

- Added `puti/server.mjs`: a zero-dependency Node standard-library read-only adapter
  exposing the `gh-hook` data directory as the noodle snapshot API, plus the built UI.
- Added `puti/Dockerfile` and `puti/docker-compose.yml` to build the upstream `ui/`
  and run the adapter as a non-root container with a read-only root filesystem and
  a read-only data mount on `127.0.0.1:18979`.
- Added `puti/README.md`, `puti/NOTICE.md`, and a 3-line `PUTI.md` pointer at the
  repository root.

No upstream Go code, `ui/` sources, README, or LICENSE were modified.
