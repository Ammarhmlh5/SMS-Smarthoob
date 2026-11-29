# Surface brief: Admin console

## Mode

Operate

## Form

Standalone Arabic RTL web application built with Refine and Supabase. The owner selected the wayfinding/signage structure for the account-management surface.

## Users and task

The application owner and explicitly authorized system administrators need to locate a customer account, understand its current access and subscription state, and take an auditable action.

## First viewport

A familiar administration shell with clear navigation for accounts, plans, and the audit log. The accounts list is the primary work area, with search, status filtering, account state, assigned plan, expiry date, and an obvious route to account details.

## Direction

Use the discipline of public wayfinding: decisive sign-band hierarchy, rapid state recognition, high-contrast action cues, and a clear next step. Translate it into standard web navigation, filters, tables, buttons, and accessible status labels; do not make the application look like an airport or replace the data table with a metaphor.

## Signature move

A compact amber wayfinding marker identifies the current result scope and high-priority account state/action. Reserve amber for that orientation and use semantic green/red for account availability.

## Constraints

- Preserve the existing product's teal identity, Arabic RTL language, and familiar operational controls.
- Do not invent account counts, pricing, plan limits, or billing behavior. Example screens must label synthetic data.
- Authorization is verified by the Edge Function and database; hiding a page is not a security boundary.
- At narrow widths, collapse the navigation and retain a usable, horizontally scrollable account table.
- Account status is enforced for Supabase data access. Direct-to-gateway sending remains an enforcement limitation until moved behind a trusted service.
