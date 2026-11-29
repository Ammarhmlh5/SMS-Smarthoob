---
description: ECC PostgreSQL and migration guidance for Supabase schema changes
applyTo: "supabase/migrations/**/*.sql,backend/**/*.sql"
---

# ECC skills: postgres-patterns and database-migrations

- Make schema and policy changes through the repository's migration workflow.
  Inspect neighboring migrations and preserve their naming and ordering.
- Treat deployed migrations as immutable; make follow-up migrations rather than
  editing already-applied changes. Plan data backfills and destructive changes
  carefully.
- Review Row Level Security for both reads and writes. Default to least
  privilege, verify ownership using authenticated identity, and do not rely on
  client-side checks.
- Review `SECURITY DEFINER` functions for a fixed safe `search_path`, explicit
  authorization, and minimal execution grants.
- Add or change indexes based on actual query patterns and account for
  PostgreSQL and Supabase migration constraints.
