---
name: reference_directus_app_test_leaked_window_listeners
description: app test counting too many calls after a window/document event — earlier mounts still listen; add enableAutoUnmount(afterEach)
metadata:
  author: Jean Claveau
  type: reference
---

A component that adds a `window`/`document` listener on mount keeps it while earlier tests'
wrappers stay mounted. Dispatching the event then runs every one of them:
`user-identities.vue.test.ts` got 24 calls instead of 2 on `visibilitychange`.

**How to apply:** `enableAutoUnmount(afterEach)` (`@vue/test-utils`) at the top of the test
file, not a loosened call count.
