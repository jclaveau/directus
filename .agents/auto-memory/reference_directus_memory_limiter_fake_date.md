---
name: reference_directus_memory_limiter_fake_date
description: Testing a memory rate limiter's window — mocking only Date.now resets the count, since the limiter also reads new Date(); use vi.useFakeTimers({ toFake ['Date'] })
metadata:
  author: Jean Claveau
  type: reference
---

A unit or blackbox test of a login-attempt limit that mocks only `Date.now` sees the
count reset: the memory limiter also reads `new Date()`. Use
`vi.useFakeTimers({ toFake: ['Date'] })`.

**Why:** both login-attempt limiter tests written for #772 were broken this way
(fix `92c4db1871`; cause as reported by the build agent, not re-verified).

**How to apply:** any test that needs a limiter window to hold still or advance. A
frozen `Date` also stops intervals that disarm on a deadline, see
[[project_directus_blackbox_flakes]].
