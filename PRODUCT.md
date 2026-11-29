# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Standalone administrator web console built with Refine and Supabase, as chosen by the product owner.

## Users

The application owner and explicitly authorized system administrators, managing customer accounts and subscriptions.

## Product Purpose

Provide a separate system-administration console for the هدهد الفواتير service. Success means an authorized administrator can find application accounts, change account availability, and assign or update manual subscription plans without accessing another customer's private business data.

## Capabilities and Constraints

- The first release manages plans and subscriptions manually; it does not collect payments or automate renewals.
- Administrator access must be verified by trusted server-side code. The owner-designated first administrator is configured during deployment and must not be trusted solely from client-side metadata.
- Account status and subscription entitlements must be enforced by server-controlled logic, not only hidden or disabled UI.
- The existing customer application uses Supabase Auth and row-level security for user-owned data. Its sending flow can contact the messaging gateway directly, which limits centralized enforcement of sending quotas until that flow is moved behind a trusted service.
- The administrator console is a separate web application from the Expo customer application.

## Evidence on Hand

- The existing application is documented in `README.md` and `docs/PROJECT-SUMMARY.md`.
- The existing source uses Supabase Auth and user-scoped PostgreSQL policies under `supabase/migrations/`.
- No existing subscription billing integration or super-administrator interface was found in the repository.

## Product Principles

- Separate administrator capabilities from customer-facing workflows.
- Enforce authorization and subscription state at trusted server boundaries.
- Preserve customer data isolation.
- Make account and subscription changes traceable.
