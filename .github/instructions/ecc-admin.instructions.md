---
description: ECC React and frontend guidance for the Vite admin console
applyTo: "admin-console/**/*.ts,admin-console/**/*.tsx"
---

# ECC skills: react-patterns and frontend-patterns

- Follow the existing Vite, React, Refine, and Ant Design conventions in the
  admin console; do not introduce a competing component or data-fetching stack.
- Keep render logic pure, effects limited to synchronization, and state in the
  narrowest appropriate component or existing shared layer.
- Validate form and API data at boundaries, and show clear loading, error, and
  empty states.
- Keep authorization decisions on the server. A hidden control or client-side
  role check is not an authorization boundary.
- Preserve keyboard access, semantic labels, and responsive behavior when
  changing UI.
