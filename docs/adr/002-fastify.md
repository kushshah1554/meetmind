# 002: Use Fastify for the API

## Decision

The backend is a standalone Fastify service in TypeScript, not Next.js route handlers, Express or NestJS.

## Why

- Schema-first: one Zod schema validates input, types the handler, shapes the response and generates the OpenAPI docs.
- Plugins cover what we need (CORS, security headers, rate limiting) and Pino logging is built in.
- A separate service can run next to the worker and database, and hold long-lived connections such as progress streams.
- Lighter than NestJS; we add only the layering we want (routes, services, repositories).

## Consequences

- Two processes to run and deploy. The web app proxies `/api` to the API.
- Structure is a convention we have to keep; the framework does not enforce it.
