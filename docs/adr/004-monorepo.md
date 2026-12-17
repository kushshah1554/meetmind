# 004: One monorepo with pnpm workspaces and Turborepo

## Decision

Web, API, worker, the Python service and shared packages live in one repository.

## Why

- The web app and API import the same Zod schemas, so a changed response shape fails the type check.
- A change across database, API and UI is one commit and one review.
- Turborepo builds packages in dependency order and skips unchanged ones.

## Consequences

- One CI pipeline sees everything and relies on caching to stay fast.
- Python sits outside the JavaScript dependency graph; a small `package.json` lets Turborepo run its tasks through `uv`.
- Shared packages are compiled, so their changes need a rebuild before apps see them.
