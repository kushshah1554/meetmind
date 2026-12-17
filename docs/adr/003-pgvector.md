# 003: Use pgvector instead of a separate vector database

## Decision

Embeddings live in PostgreSQL with the pgvector extension, next to the data they describe. Keyword search will use Postgres full-text search.

## Why

- One database to run, back up and pay for (nothing).
- Vectors are written in the same transaction as their transcript, so they cannot drift apart.
- The workspace filter is an ordinary `WHERE` clause on the same table as the vector.
- Hybrid search can combine both rankings in one query.

## Consequences

- The vector and full-text indexes are not created yet; they arrive with search in week 4.
- Filtered approximate search can return too few rows and will need tuning and measuring.
- Revisit if vector count or query latency outgrows one Postgres instance (roughly tens of millions of vectors).
