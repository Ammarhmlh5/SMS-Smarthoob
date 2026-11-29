---
description: ECC React Native and Expo guidance for the mobile app
applyTo: "app/**/*.tsx,components/**/*.tsx,hooks/**/*.ts"
---

# ECC skill: react-native-patterns

- Use React Native and Expo APIs, not browser DOM elements or web-only
  navigation patterns. Follow the existing Expo Router structure.
- Keep route components focused; validate route and deep-link parameters before
  using them.
- Keep server, UI, route, and form state in their existing appropriate layers.
  Do not add a new state or data-fetching library without need.
- Handle loading, error, and empty states explicitly. Clean up subscriptions and
  asynchronous effects, and preserve accessibility labels and roles.
- Never trust the client to authorize sensitive operations or determine
  subscription entitlements. Do not ship privileged credentials in the app.
