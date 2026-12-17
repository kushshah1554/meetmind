# 001: Use BetterAuth for authentication

## Decision

Authentication runs in the Fastify API using BetterAuth, with email and password plus GitHub, and sessions stored in Postgres. The browser reaches it through the web app's `/api` proxy.

## Why

- Password hashing, session tokens, cookie flags and the OAuth flow are easy to get subtly wrong. We do not write our own.
- It is open source and keeps users in our database: no per-user bill, and self-hosting still works.
- Database sessions (not JWTs) can be revoked immediately: log out, or delete the row.
- The proxy keeps the session cookie first-party even when web and API are on different hosts.

## Consequences

- Each authenticated request reads the session from Postgres.
- The library owns the `sessions`, `accounts` and `verifications` tables; upgrades may need migrations.
- Behind a proxy, `TRUST_PROXY` must list it, or every user shares one rate limit.
- Next.js forwards a client's `X-Forwarded-For` unchanged, so production needs a proxy in front of it that overwrites the header (Vercel and Caddy do). The per-email limit holds either way.
- No email verification or password reset yet; both need outgoing mail.
