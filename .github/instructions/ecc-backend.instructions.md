---
description: ECC backend, API design, and security guidance for Node and Supabase functions
applyTo: "backend/**/*.mjs,backend/**/*.ts,supabase/functions/**/*.mjs,supabase/functions/**/*.ts,lib/**/*.ts"
---

# ECC skills: backend-patterns, api-design, and security-review

- Validate request bodies, query parameters, and external API responses before
  use. Return explicit errors using the existing endpoint conventions.
- Derive user identity from a verified session or token; never trust a
  client-supplied user ID, role, plan, or payment status.
- Check authentication, authorization, ownership, and subscription limits on
  the server for every sensitive operation.
- Keep service-role keys, payment credentials, and provider secrets in server
  configuration only. Do not return or log them.
- Use narrow, named business operations; do not expose arbitrary SQL, table
  updates, or RPC selection to clients. Apply rate limits and idempotency where
  operations can trigger payment or message delivery.
- Follow existing response and error formats rather than imposing a new API
  envelope or repository abstraction.
