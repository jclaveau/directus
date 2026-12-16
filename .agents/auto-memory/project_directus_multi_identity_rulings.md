---
name: project_directus_multi_identity_rulings
description: Multi-identity design (#772) — jean's rulings 2026-11-26/30, later rounds overturn earlier ones, rulings up to 17 and 30-32 built (head d8d54acbf4, autoreviewed 100%, not merged; Rule 34 withdrawn); 35 A built (identity-only operations on UserIdentitiesService, inside #772; autoreview reset), 36 keep (getUserByEmail stays on UsersService); 3 B + 7 A bundles = PR #782 stacked on #772 (its rulings built through 68 A; merged into #772 as 9c923a70ed 2026-12-02); 37 B + 38 A built in #772 (head bc5f5cdd42, 100%); email column dropped, primary flag, identity kind AND built-in provider `email` (never `password` / `default`), its protocol (ex "driver") `password` (was `local`), login / link / register as separate routes; rounds of 2026-12-09/11 (172-186: verified-address, dispute, verify-link, sign-up rules, built 2026-12-11, not pushed) at the end of the file, 184 and 187 closed
metadata:
  type: project
  repeated_on: [2026-12-08]
---

Read bottom-up: rounds 2026-11-28/29 below overturn parts of the first round
(`primary_identity` → `primary` flag, kind `email` → `password`, S3 A → 2 A).

**Kind name, read first: the identity kind is `email`, NEVER `password`.** Ruling
24 B (2026-11-28) renamed `email` → `password`; 14 B (jean 2026-11-30) renamed it
back, once adding an email identity and setting the account's password became two
requests (the add takes no password, `PATCH /users/me` sets it). Every `password`
kind below is history: do not rename `email` back to `password`, and do not read
24 B as current.

First design round 2026-11-25/27. Build go (jean 2026-11-27: "go, open the pr and
/pr-autoreview it once done"): #772 exists as a draft, so update its body, mark it
ready, autoreview once CI is green; merge stays a separate ask. Sketch: `directus_user_identities`
(user FK ON DELETE CASCADE, kind email|<provider>, value, verified, auth_data moved
from users, unique(kind, lower(value))); `directus_sessions.identity` FK so refresh /
logout call the provider that opened the session.

- **Linking = B (jean 2026-11-26):** an SSO login whose identity no account holds,
  carrying an email an account already has, is refused (403, as today via the email
  unique check). The same SSO login made from a logged-in session adds the identity
  to that account. Never auto-link by email match (pre-account takeover).
- **S3 unverified new email = A, in the multi-identity PR (jean 2026-11-26):** a known
  user's unverified new email from the provider lands as an identity `verified: false`;
  #749 will NOT merge before multi-identity.
- **Columns (superseded 2026-11-27 by point 8 = E below):** `password` stays on
  `directus_users`. The earlier "`email` stays as a code-written copy" ruling is void.
  Password norm (web): one per account (Microsoft, Google, Apple, GitHub, Keycloak,
  Supabase); per-email only in Auth0 linked db identities.
- **Old email after a provider-side change (jean 2026-11-27, agreed):** when the provider
  sends a new verified email, the old email stays a verified identity the user can
  remove, shipped only together with a remove endpoint.
- **Points 1-4 (jean 2026-11-27):** 1 = every migrated email identity is
  `verified: false` (Directus keeps no verified flag, only `status: unverified` for a
  pending registration; the consumer has never verified one). 2 = B was ruled, then
  overturned by 9 = A below. 3 = A refined: the password login takes the account's primary
  identity whatever its verified flag, plus any verified email identity. 4 = A:
  removing an identity ends the sessions it opened (`directus_sessions.identity` FK
  ON DELETE CASCADE); the account's last identity can't be removed (400); an account
  may hold zero identities (token-only user).
- **Point 8 = E (jean 2026-11-27):** `directus_users.email` is DROPPED.
  `directus_users.primary_identity` (nullable M2O → `directus_user_identities.id`) is
  the only source; it may point at an SSO identity (providers sending no email:
  GitHub private, Apple after 1st login, openid without `email` scope, LDAP without
  `mail`, opaque SAML NameID). Single-column FK, so `@directus/schema` and
  `directus_relations` model it as a plain M2O (no composite-FK probe needed).
  Request params keep the key `email` (`POST /auth/login`, invite, password
  request/reset, SDK `LocalLoginPayload`): the api resolves it through identities
  (kind email, `lower(value)`). Rejected: C (email as composite FK `(id, email)`),
  D (rename `primary_email`), F (email kept as a trigger-derived read-only copy).
  Why E is affordable: the fork has one consumer, auditable (its code + its
  permissions/presets/Flows rows reading `email`); upstream merges are bounded to
  BSL v11.x. Blast radius in-repo (grep 2026-11-27): ~39 api, ~29 app, 8 sdk, 15
  packages files, 89 test files. The consumer's audit + PR ride the fork bump that
  brings #772.
- **Point 9 = A (jean 2026-11-27, overturns 2 B):** the unique index on
  `(kind, lower(value))` covers every row, verified or not: one address = one
  account, as `users.email` unique guaranteed before 8 E. A second account sending
  an address already held, even unverified, gets 400 `RECORD_NOT_UNIQUE` on
  `directus_user_identities.value`. No claim/takeover flow in the product: whoever
  wants an address held unverified by another account asks the operator by email,
  and an admin moves or removes the identity. Point 7 (verifying an email another
  account holds) dissolves: no two accounts can hold it.
- **Point 5 = A (jean 2026-11-27):** `provider`, `external_identifier` and
  `auth_data` move to `directus_user_identities` (SSO row: kind = provider name,
  value = external_identifier, auth_data) and are dropped from `directus_users`.
  Password login = password set + an email identity: the one-provider lock ends.
- **Point 6 = A (jean 2026-11-27):** a user reads their own identity rows, never
  `auth_data`; no create/update/delete through `/items` (adding = verification flow
  or linking B from a session, removing = the remove endpoint); admins full. jean
  asked to carry over EVERY single-provider guard. Audit 2026-11-27 (code read):
  login checks `status active` + `provider === providerName` + stall + login-attempt
  limiter + TFA (`authentication.ts:142`); non-admin can't write `provider` /
  `external_identifier`, writing either nulls `auth_data` (`users.ts:289-306`);
  self-read app-access excludes provider/external_identifier/auth_data; Flow log
  operations redact `payload.external_identifier`/`auth_data` (`flows.ts:733`);
  `auth_data` hidden in the app; `provider` choices filled from the configured
  providers (`get-field-system-rows.ts:9`); refresh/logout pick the driver from
  `user.provider` (→ `directus_sessions.identity`); SSO lookups by
  lower(external_identifier) with no provider filter (→ per kind). Gaps found:
  password reset never checks the provider (`users.ts:663`), harmless today, opens
  a password login on an SSO-created account once 5 A lands (point 10, asked);
  the SSO identity's value is not self-readable today (6 refinement, asked).
- **6 refinement + 10 (jean 2026-11-27):** 6: an SSO identity's `value` is not
  self-readable (parity with today's hidden `external_identifier`); email values are.
  10 = A: password reset is refused (403) on an account with no password; a first
  password is set only from a logged-in session, so offboarding at the IdP keeps
  locking an SSO-created account out.
- **Point 11 = C (jean 2026-11-27):** an SSO identity row gets `user_info` (jsonb,
  EVERY claim of the driver's `userInfo`, overwritten on each login, no key list: keys
  differ per driver, SAML sends URIs, oauth2 has no standard) and `scope` (the scope
  the token response says was GRANTED, fallback the configured `AUTH_<P>_SCOPE`; `~`
  for ldap/saml). What is stored = what the consumer's scope/IdP config asks; naming
  it on a consent page is the consumer's job, not core's. Never in `user_info`:
  accessToken/idToken (refresh token stays in hidden `auth_data`). Flow logs redact it
  like `value`; check in build that the sync write creates no `directus_revisions` row.
  Why (jean): `scope` is stored so a later, wider scope can be told apart per identity;
  the provider-side consent screen is not the consumer's GDPR consent.
- **S3 x 9 A = F (jean 2026-11-27, design round closed):** provider sends a known
  user's new email another account holds (verified or not). The SSO login always
  passes (a refusal lets a squatter lock an SSO user out). No email identity added,
  nothing moved or merged (E notifications and C move dropped); the new email lands
  in the SSO row's `user_info` (11 C); warn log. Postgres view
  `directus_user_identity_conflicts` joins `lower(user_info->>'email')` to `email`
  rows of another user, with an index on that expression (`TODO(#610)` other DBs);
  the operator reconciles by hand. No conflict = the email identity is added (S3 A).
- **#477 (jean 2026-11-27):** handled in #768, which merges before #772.
- **Rebase gotcha:** hhh-dev blackbox tests starting an ldap / oauth2 / openid instance
  that can't tell a verified email fail the boot on this branch: add
  `AUTH_<P>_REQUIRE_VERIFIED_EMAIL=false` to them (`f05aade969`).
- **Focus (jean 2026-11-27):** stay on #772 until it merges; do not raise the #749
  rebase or other PRs meanwhile.
- **Today, from code (not run):** a password user's SSO login with the same email is a
  403 `InvalidProviderError` via the email unique check, NOT a second account;
  `external_identifier` is unique across providers and looked up without a provider
  filter in all four SSO drivers.
- **S3 moved (jean go 2026-11-26):** #749's `c30265aea6` + `5092d8ae9b` cherry-picked
  onto `multi-identity` (hhh-dev base) as `4254b43afb` + `0e24fe4728`, driver tests cut
  to the verified-email cases. #749 untouched; it rebases after multi-identity merges.
- **#772 autoreview finding 1 = A (jean 2026-11-26):** when the identifier IS the email
  (oauth2 without IDENTIFIER_KEY, openid without the identifier claim), an unverified
  email is refused (401 InvalidCredentialsError) before `fetchUserId`, also for a known
  user. Finding 2 (boolean env read only off process.env, `_FILE` "true\n" = false):
  jean asks for it in the env layer (`createEnv`/`cast`).
- **Finding 2 placement = own PR (jean "go", 2026-11-26):** branch
  `v11.10.1-feat/env-strict-boolean` off hhh-dev, worktree `env-strict-boolean`; every
  boolean-typed key refuses anything but true/false/1/0 from any source, `_FILE` values
  trimmed unless string-typed; not part of #772 (draft PR of `multi-identity`); PR body
  planned with `Related: #772`. Same subject as issue #477 (wide `toBoolean` fix,
  [[project_directus_shared_settings_source_of_truth]]); jean was not recorded asking
  for a link to it.
- **#773 MERGED 2026-11-27 (`e1f5f44c92`), case ruled A:** a boolean-typed value is
  trimmed + lowercased from every layer (`TRUE`, `" true\n"` read true), `yes`/`on`/`""`/
  `null` refused. #772 rebased on it; its `validateBooleanEnv` call in `auth.ts`
  dropped (`b5618c6381`): TYPE_MAP's `AUTH_.+_REQUIRE_VERIFIED_EMAIL` covers it.
- **#772 /pr-autoreview done 2026-11-27, not merged** (head `ad30fcea43`, CI green,
  100% of added lines reviewed). Results, 30 choice blocks + one recommendation each:
  https://github.com/jclaveau/directus/pull/772#issuecomment-7227424338 . Fixed as
  ruling-backed (11 C): M12 Flow log redacts nested `primary_identity` value/auth_data/
  user_info; M13 token claims dropped from `user_info` at any depth (was choice 28).
  Awaiting jean, none ruled yet: (1) now / A / B on choices 1-27, 29-30; (2) go on the
  held coarse module/route renames; (3) keep `utils/user-name.ts` literal `'email'`
  (recommended) vs importing `EMAIL_IDENTITY_KIND`.
- **#772 autoreview choices, jean 2026-11-28 (no build go yet):** 21 A (a linked
  provider never rewrites the role); 12 A as long as it keeps today's Directus login
  (email stands in as the SSO value); 8 A (one transaction); 27 = now (an auth.create
  filter's rewrite is the consumer's job); 16 A (reset_url checked first); 22 A
  (`prompt=login` on a link); 3 A (SAML link refused) + oos issue #777 (signed
  RelayState, conflicts view misses SAML claim); 25 A (auth.update on a link); 19 A
  as the minimum (case-only rewrite stays verified), lowercasing asked; 20 = invites
  oos, issue #778, rewritten in another PR. Asked back, not ruled: 15 (unique index?),
  24 (kind by driver), 1 (+ no reconciliation outside a logged-in link?), 18
  (`email` still writable?), 10 (why ada reads bob's identities), 23 (why nullable).
  Later: 2, 4-7, 9, 11, 13, 14, 17, 26, 29, 30, renames, user-name.ts literal.
- **Round 2, jean 2026-11-28:** 19 = A (kept as typed, matched by lower(value)).
  18 = A on update: `email` is never PATCHable on users, only an identity's value is;
  on create asked (18 B). 23: a user with no identity is a bug (overturns 4 A's
  token-only account); create refusal + migration failure asked. Asked back: 15
  (jean proposes a `primary` flag on identities with unique(user) where primary,
  vs composite FK NOT NULL), 24 (jean: kind `email` misleading, `password`?; `local`
  is Directus's own password store, not posix), 1 (jean: add an identity only from a
  logged-in session; overturns S3 A; an IdP sending an unverified address squats it
  today, sso-identity.ts:363), 7 (refuse provider/external_identifier like email).
- **Round 3, jean 2026-11-28:** 15 = the `primary` FLAG (b772's 15 B; jean
  2026-11-29 corrected my misread as a772's 15 A): `directus_users.primary_identity`
  is DROPPED, each identity row gets `primary` boolean with unique(user) where
  primary; an account with no flagged row takes "the first" identity
  = the oldest by a new `date_created` column (default now(); jean 15 B, uuids
  being random); also picks the replacement of a removed primary (point 9). 24 = B: the local drivers' kind is
  renamed `password` (value = the address), for every local driver whatever its
  name ("password is not an SSO driver"). 18 = B: `email` refused on users create
  too, identities nested. 23 = A, message "A user needs an identity"; legacy users
  with no email nor SSO id fail the migration. 7 B (refuse provider/
  external_identifier) not answered. 1: "even if unverified, it should trigger a
  duplicate" read as asked (conflicts view vs register refused).
- **Point 1 = D, jean 2026-11-29 (overturns 1 A/S3-side claim refusal for
  unverified holds only):** an address another account holds unverified still
  refuses bob's register (RECORD_NOT_UNIQUE). A password reset on an address
  whose identity is unverified mails NO reset token: it mails the address
  "This address logs in with "<provider>"." + "Not yours? Register it: <token>".
  `POST /users/register` with that token drops the unverified hold and creates
  bob's `password` identity verified. A verified hold is never dropped (9 A:
  admin moves it). Closes the takeover where a reset on ada's unverified primary
  handed bob ada's account. New blackbox step `these mails were sent`.
- **Round 5, jean 2026-11-29:** 2 = A (an SSO login never adds a `password`
  identity; the address stays in user_info; identities added only from a logged-in
  link). 7 = B (users PATCH refuses provider/external_identifier). 13: down()
  refuses an account holding 2+ SSO or 2+ password identities, the consumer dev
  fixes it first. 29 = A (remove button hidden on the last identity). Asked: 4/5/26
  link flow example, 6 (jean: identities only added or deleted, never edited), 11
  rewrite, 14 (a provider interface), 17/30 rewritten without primary_identity.
- **Round 6 (2026-11-29, no code changed, no build go):** 6 = C (identities only
  added / deleted, `value` never rewritten, `primary` still patchable). 11 = B (filter
  key stays `email`, builder typed from identities `value`). 13 = C confirmed (down()
  refuses 2+ SSO or 2+ password identities). 14 = A (store `SsoLogin.email` on the SSO
  row, view joins on it). 17: reading identities MUST stay scoped to the reader's own
  identities: no grant copied, another user's preview falls back to name / "Unknown
  User". SSO link cases (4, 5, 26) deferred until the rest is done. 30 reframed: it is
  the cache page's entry `user: {id, email}` label (`cache-events.ts:1846`, filter by
  email from 333bee0559), not a cache event; jean asked why an email beside the id.
  30 = B (the cache page labels the entry with userName(), never "Public" for a
  logged-in fill). `user-name.ts` keeps its literal, `'password'` under 24 B.
- **Round 7 (2026-11-29):** 4 = A (a link starts at `GET /users/me/identities/
  <provider>`, never `link=true` on the login route). 5: "POST /auth/login should
  never create an identity" = 5 A (a link adds only its own identity, the provider
  address stays in user_info). Asked: 26 B (login callback routed by the cookie's
  linkUser) vs 26 C (own `/users/me/identities/<provider>/callback`, a 2nd redirect
  URI the consumer registers at the IdP; oauth2.ts:68 / openid.ts:79 build one fixed
  redirect_uri today), and 31 (does a first SSO login still create the account).
- **31 = B (2026-11-29, replaces 31 A):** registration and login are split the
  same way for every provider, `password` treated as one provider among others
  (jean: simpler mental model). `/auth/login/<p>/callback` only looks up; a
  first SSO login of an unknown subject is refused ("Invalid user credentials.").
  `GET /users/register/<p>` + `/users/register/<p>/callback` create the account
  and its first identity, gated by `directus_settings.public_registration` (403
  FORBIDDEN "Public registration is disabled" like `/users/register`), role from
  `public_registration_role`. LDAP: POST `/users/register/ldap`. Third redirect
  URI per provider. `AUTH_<P>_ALLOW_PUBLIC_REGISTRATION` kept, see 32. `/users/register` becomes `/users/register/password` (jean: clearer;
  SDK `registerUser` follows). The app's login page gets a "register with <p>"
  button per provider. 33 = A: new account's role = `AUTH_<P>_ROLE_MAPPING`
  match, else `AUTH_<P>_DEFAULT_ROLE_ID`, else `public_registration_role` (changelog:
  DEFAULT_ROLE_ID unset used to give no role). Multi-role per account comes in a
  follow-up after #772 merges (jean), so no per-provider role design here.
- **32 = B (2026-11-29):** `directus_settings.public_registration` is the master
  switch; `AUTH_<P>_ALLOW_PUBLIC_REGISTRATION` only narrows it (`=false` closes that
  provider, unset inherits, `=true` never opens what the setting closed: 403).
  The `password` provider gets the same flag, so SSO-only signup = setting true +
  password flag false. Changelog both upgrade traps: setting on + SSO flag unset now
  OPENS that provider; upstream SSO onboarding (setting false + flag true) closes
  until the setting is turned on and password narrowed.
- **26 = C (2026-11-29):** two callbacks. `/auth/login/<provider>/callback` is a
  lookup only, never writes an identity. `/users/me/identities/<provider>/callback`
  is the only identity write: it trusts `linkUser` from its own signed cookie
  (`oauth2.<provider>.link`; SameSite=strict withholds the session there), and the
  INVALID_TOKEN retry re-signs that cookie. The driver gets one redirect_uri per
  purpose; the consumer registers the 2nd at the IdP (docs name it), else
  `redirect_uri_mismatch` on link. All #772 choices now ruled. The reviewer's held rename list
  was never saved: re-propose names at build for `link-user`, `sso-identity`,
  `user-identities`, `verified-email`, `app/src/utils/user-email.ts`. 1 D adds a
  blackbox step `these mails were sent`.
- **Build go (jean 2026-11-29: "attack the code, open the pr and /pr-autoreview
  it"):** build pushed to #772 (`736459458b`..`5aa685a634`, merge `dcbf00bb70`);
  brief given to the build agent: no rename beyond what 24 B forces (candidates come
  back ranked), uncovered decisions come back as open questions. jean confirmed:
  #772 = multi-identity only ("big enough for one dedicated pr"), multi-role is its
  own PR.
- **Build reported 2026-11-29** (agent's report, not re-verified): head `6232406201`,
  CI jobs green, codecov API patch 96.38% (`codecov/patch` status not yet posted);
  `/pr-autoreview 772` launched 2026-11-29 after the report, asked to turn Q1-Q10 +
  the `OPEN(#772)` markers into now/A/B gherkin blocks without fixing them (its
  results go in a PR comment; not reported yet); no merge. Partial: 1 D (mail
  sent, bb step `these mails were sent` waits on Q2); 19 A dissolved under 6 C / 2 A
  (Q7). 20 = #778.
- **Second autoreview done 2026-11-29, not merged** (head `72a2a8476a`; reviewer's
  report: CI green but CodeQL rate-limit alerts, autoreviewed 100%): 6 fixes pushed
  (`8ebbccf7be`..`72a2a8476a`); **30 choices, Rules 1-30, none ruled**, now/A/B gherkin in
  https://github.com/jclaveau/directus/pull/772#issuecomment-7257506715 (keep numbers;
  Q1=R4, Q2..Q10=R21,22,23,24,25,26,27,28,13; `OPEN(#772)`=R29, identifier renames=R30).
  Red ones: R1 LDAP register/link binds with no limiter, R2 SSO register skips
  `public_registration_email_filter`, R3 removed identity grants access until the
  CURRENT_USER cache TTL. Rule 30 is separate from the file renames below.
- **Point 1 D REVERSED, jean 2026-11-30 (no build go):** a reset on an address held
  unverified mails the reset token to it, as upstream did (1 A): ada added bob's
  address, so she answers for bob changing her password. A successful reset marks the
  identity verified. Drop the release (verifyReleaseToken, mailUnverifiedHold,
  `release-unverified-identity`, register `token` param + SDK 72a2a8476a); round-2
  Rules 4, 5, 22 moot. Shared account (ada's github still logs in) out of scope, 1.1 A:
  bob may remove ada's identity. **1.2 (jean): an account holding a password identity
  MUST have a password; null is a bug.** Asked back (round 3, Rules 1.3-1.6): migration
  of SSO users with an email (A: email to the SSO row, no password identity; reverses
  13 A's "drop the copy" for them), add route takes a password when the account has
  none, admin users create with no password refused (invite instead), `invited`
  status exempt.
- **1.3 A + 13 A, jean 2026-11-30 (no build go):** up() writes an SSO user's legacy
  address on the SSO row's `email` column only, NO password identity (upstream an SSO
  provider user never logged in with a password; the build's password row had no
  ruling behind it). So down() KEEPS the copy from the SSO row's email (reverses
  jean's round-2 view on Rule 13), and refuseUnrevertibleUsers names the users whose
  address another account also holds, before writing: "The users ["ada","bob"] hold
  the same address: give one of them another address, then revert." Plus the
  >128-char refusal of round-2 13 A. **1.4 A** (jean 2026-11-30): `POST /users/me/identities`
  kind password takes a `password`, required when the account has none, refused when
  it has one. **1.5 A**: an admin's users create with a password identity and no
  password is refused ("Invalid payload. A password identity needs a password."), the
  admin invites instead. **1.6 (jean): an invite should be created WITH a password**,
  no `invited` exemption. **1.6 A**: inviteUser stores a random password nobody knows
  (hash only, never returned; login + reset refuse `invited`), accept replaces it.
  **1.7 A**: acceptInvite also marks the password identity verified, same transaction
  (the mailed token proves the mailbox).
- **Round-2 leftovers ruled, jean 2026-11-30 (no build go):** 10 A (revisions of
  identities conceal `auth_data`, keep `user_info`), 14 A (a link's `prompt=login`
  wins over AUTH_<P>_PARAMS), 15 A (user/kind/value/verified `readonly: true`), 17.1 A
  (app LDAP link dialog), **17.2 A amended:** removing an identity asks the user to
  TYPE the identity's address (the SSO row's `email`, or its `value` when the
  provider gave no address) to confirm, 20 A (`POST /users/me/identities/<id>/verify`
  under the login limiter + a route taking the token back), 25.1 A (subtitle
  `{{ identities.value }} {{ identities.email }}`), 25.2 A (mention search reads
  identities.email, `value` only on password rows), 25.3 A for (a) (b) (c), 26 A
  (delete refuseIdentityRewrite), 27 A (pg translator maps the (kind, lower(value))
  index to field `value`), 28 A ((a) = remove + owner re-adds). **24 A** (login flow
  cookie renamed `<driver>.<provider>.login`: the fork's only consumer enables no
  external provider, so no in-flight login breaks). **29.1 A** (an env var, default
  false, mails the verify token at the add), named
  `EMAIL_VERIFICATION_ON_IDENTITY_ADD` (shares the radical of
  EMAIL_VERIFICATION_TOKEN_TTL, TYPE_MAP boolean). **29.3 B** (getIdentity
  abstract, base fallback + getUserID deleted from base and all 5 drivers; jean: the
  size of the diff vs upstream is not a reason). **29.2 A** (SAML links and
  registers like oauth2/openid): link + register start routes; each start signs a
  flow cookie `saml.<provider>.<purpose>` (purpose, linkUser, redirect, AuthnRequest
  id, random nonce; `sameSite: 'none'`, `secure: true`, 5 min, so https only);
  RelayState carries the nonce only, the ACS reads the matching cookie then clears it;
  the ACS checks `InResponseTo` against the cookie's request id; a response with no
  matching cookie (IdP-initiated, someone else's RelayState) can only log in. Rejected
  B (signed flow in RelayState, no cookie): bob's link RelayState posted from ada's
  browser lands ada's SAML identity on bob. A also closes the older unchecked ACS
  redirect to RelayState (saml.ts:208). Testable in bb (`auth-saml` IdP).
- **Build go (jean 2026-11-30: "go", after 29.2 A):** a background agent builds every
  2026-11-30 ruling not yet in the code, one commit per ruling, in the `multi-identity`
  worktree; push only `git push origin HEAD:v11.10.1-feat/multi-identity`; tests in CI;
  a choice met during the build stops it and returns as gherkin; no merge, branch switch
  or new PR. 29.2 A covers SAML link, so it overtakes 3 A / oos issue #777. NOT covered
  by that go: build-agent file renames, eta "only" wording fix, tmp sweep. Supersedes
  the "(no build go)" notes of the 2026-11-30 bullets; not reported yet.
- **Autoreview Rules ruled, jean 2026-11-30 (no build go):** 1 A (LDAP register
  refused before the bind, link bind limited as a login), 2 A (SSO register applies
  `public_registration_email_filter`), 3 A (identity write purges the CURRENT_USER
  filter context), 6 A (a write leaving a user no identity refused), 8 A (mention mail
  + TFA use the primary identity's address, SSO rows included), 9 A, 11 A (migration
  rewrites permission fields `email` → `identities` + read on its rows), 12 A, 16 A
  (identities fully typed in the SDK like other system tables + add/update commands),
  18 A (non-boolean `primary` refused; Directus checks no type on write, cast-boolean
  acts on read only), 19 A, 21 A (mailpit), 23 A (link answers the row), 30 A (all
  identifier renames). **20 (jean):** adding a password identity stores it unverified
  and mails NOTHING; verifying is a dedicated action (limiter asked, round 2 Rule 20).
  **28 (jean's view):** only `primary` is writable through /items or nested; every
  other identity write lives in the api's own logic. Asked back with rewritten
  gherkin (round 2): 4, 5, 10 (keep revisions for disputes, conceal auth_data only),
  13 (jean: down() needs no copy from the SSO row's email), 14, 15, 17.1/17.2, 20, 22,
  24, 25.1-25.3, 26, 27 (index enough; translator mangles the field name), 28, 29.
  7: confirmed A is the recommendation, not ruled. jean asked to stop writing "1 D":
  call it "the unverified-hold mail" / "the release", and to write full sentences.
- **2026-11-30 rulings build reported** (agent's report, not re-verified): C1-C13 built,
  none blocked, head `7c85d95202`, CI green, pushed to `v11.10.1-feat/multi-identity`,
  no merge. `/pr-autoreview 772` launched 2026-11-30 after the report, asked to carry
  the 9 build choices as numbered blocks; its results not reported yet. Behaviour
  change disclosed: accepting an invitation now flushes the response cache (1.7 A is an
  identity write, 3 A), `cache-user-role-writes.feature` re-pinned to MISS.
- **Build choices Rules 1-9, none ruled (keep numbers; `now` = `1994519bba`, A = the
  other way; gherkin was in the agent's `build-choices.feature`):**
  1 verify route, now 400 on a non-password identity, 204, own per-account limiter / A
  verify answers the row, the mails spend the login limiter.
  2 driver with only `getUserID`, now login 500 / A fallback keeps it logging in.
  3 IdP-initiated SAML (no flow cookie), now logs in, redirects to an allowed
  RelayState / A refused 401.
  4 SAML link at the ACS, now `{ id }` or a redirect / A the whole row (as 23 A).
  5 remove confirm asks to type, now provider_email, else value, else kind name / A
  always the value, no confirm when none.
  6 app LDAP register, now 204 then a second login request / A register opens the
  session (`mode: session`).
  7 app identities panel, now "unverified" and no button / A a Verify button.
  8 bb `these mails were sent`, now subject equal + text substring / A whole text,
  whitespace collapsed.
  9 column rename, now the index and the conflicts view's column renamed to
  `provider_email` too / A they keep `email`.
- **Open questions Q1-Q10, none ruled (keep numbers):** Q1 migrated identities are
  `verified:false`, so under 1 D every migrated user's password reset gets the "logs
  in with" mail: mark migrated rows verified? Q2 mail capture: A mailpit / B sendmail
  stub / C nodemailer stub (CI: `spawn /usr/sbin/sendmail ENOENT`). Q3 provider the
  1 D mail names: `primary desc, date_created asc` of the other identities,
  `password` if the hold is the only one. Q4 link response `{data:{id}}` or the row.
  Q5 register cookie `<driver>.<provider>.register`. Q6 app: presets subtitle,
  mention search on `identities.value`, register redirect
  `/admin/login?continue=`, "Email" label, fieldTypedFrom, no LDAP register button,
  POST/PATCH identities not wired in the UI. Q7 confirm 19 A moot. Q8 duplicate
  address within one batch caught only by the DB index (400 RecordNotUnique). Q9 on
  user create an identity row with an `id` is created: an id owned by another user
  could move it, refuse? Q10 no down() test.
- **`OPEN(#772)` markers:** `users.ts:1040` (route the verify-address token goes
  to), `saml.ts:58` (ACS carries no state, so no SAML register), `auth/auth.ts:39`
  (driver that never wrote an identity row can't log in), `oauth2.ts:265` +
  `openid.ts:349` (email syncs only with syncUserInfo on).
- **Rename candidates, nothing renamed (first = proposed):** `link-user` →
  link-session-user > session-account > identity-link-target; `sso-identity` →
  sso-login > provider-identity > identity-resolution; `user-identities` →
  identities > identity-store > account-identities; `verified-email` →
  email-verification > address-trust > identity-verification;
  `app/src/utils/user-email.ts` → user-identity > identity-display >
  primary-identity.
- **Behaviour the build changed beyond the rulings:** register of a held address =
  400 unique error on `directus_user_identities.value`, not 204; nested identity
  creates now write activity + revision rows (the 11 C "sync write makes no
  `directus_revisions` row" check was not reported); limited user's `PATCH /users/me
  {provider}` = 403 field access; CLI `init` writes a raw identity row; the bb
  scenario "a batch moving an email…" was removed.
- **Dropped by that review (reviewer's call, not jean's):** `verifyPassword` skipping
  an unconfigured provider (ends in `InvalidCredentialsError`); misleading log text on
  concurrent email syncs; concurrent first logins of one subject → 403 (predates #772).
- **Build + review choices (Rules 1-14), jean 2026-11-30, no build go:** 7 A (app
  Verify button on an unverified row), 8 A (`these mails were sent` matches the whole
  text, whitespace collapsed). SAML and LDAP declared out of scope: their choices
  (3, 4, 5's ldap row, 6, 10, 12) go to oos issues #777 (SAML) and #619 (LDAP), and
  both providers are to be "disabled" (how: asked back). 11: the app and the API must
  agree (which way: asked back). Asked back: 1 (the scenarios must run the same chain),
  2 (what an "extension driver" is: none exists, the driver list is closed), 9 (why
  A), 13 (the migration should also translate `provider`/`external_identifier`
  field permissions), 14 (jean: setting a password and adding an email identity are
  two steps; kind `password` back to `email`?, overturning 24 B).
- **Round 6, jean 2026-11-30, no build go:** 11 = A (unset
  `AUTH_<P>_ALLOW_PUBLIC_REGISTRATION` follows `public_registration`, as 32 B;
  `/server/info` reports it so the app shows the button). 14 = B (two requests,
  kind `email`, overturns 24 B). 15 = A: SAML and LDAP stay refused at boot by the
  existing out-of-scope switch (`validateOutOfScopeFeaturesEnv`,
  `OUT_OF_SCOPE_FEATURES_ALLOWED`, [[project_directus_pr769_oos_refusal_rulings]]);
  nothing removed. 13: no kind filter on the identities read ("overengineered, the
  env vars are enough": every user may use every allowed provider); asked whether
  `provider`/`external_identifier` move to `identities` like `email` (13 C). 1:
  jean asked about counting only failures (1 B: a mail request never fails, so
  nothing bounds the mails); then 1 = now (jean: "follow your reco": the mails keep
  their own counter with the login budget, never suspending). 13: jean asked whether
  the consumer has such policies: its schema-sync has none listing `provider` or
  `external_identifier`, only `*` own-row reads, which the migration already covers.
- **Build go (jean 2026-11-30: "go", after round 6 + the consumer check):** background
  agent builds 11 A, 14 B (add takes no password, only `PATCH /users/me` sets it; kind
  `email`; 1.2 "a password identity MUST have a password" no longer holds), 7 A, 8 A,
  `OUT_OF_SCOPE_FEATURE_ISSUES` saml → #777. Nothing to build: 1 now, 9 now, 13 now
  (no consumer policy lists the moved provider fields; repo schema-sync only, prod not
  checked), 15 A; Rule 2 dropped (the driver list is closed, no "extension driver").
  Renames covered, for a Sonnet agent after the build: `identityPurpose` →
  `flowPurpose` (shadowed the router's param), `addIdentity` → `createMyIdentity`,
  `emailIdentity` → `emailIdentityId`, `bindAsLimited` → `bindWithAttemptLimit`.
  To ask back: `/users/register/password` + any `password` provider / env flag name
  (14 B did not cover them). No merge; not reported yet.
- **Rule 16, asked 2026-11-30, unruled:** jean asks why not allow a password reset on
  an account with no password. now = keep 10 A (recommended: an IdP-offboarded user
  would set a first password through a personal address) / A = reset sets it
  (`users.ts:1030`, `:1093`). While 10 A holds, an SSO-only account's first password
  comes ONLY from `PATCH /users/me`, never the reset mail.
- **Round 6 build reported 2026-11-30** (agent's report, not re-verified): 11 A, 14 B,
  7 A, 8 A, saml → #777 pushed (`30f0dcce3c..dc711cd684`), PR body updated, no merge;
  CI not waited on (check run 46414316955); no local tests. 14 B also dropped the 1.4 A
  add `password` rules and the 1.5 A create refusal. 11 A is reported by `GET /auth`
  (the app reads providers there), not `/server/info` as the round-6 ruling line says.
  The report does not cover the 4 build-go renames.
- **Round 6 build choices, none ruled** (keep numbers; agent's `now` cells not checked
  against code; gherkin in the session scratchpad `round6-open-choices.feature`):
  1 `password` sent with an add: now Joi `"password" is not allowed` / A the refusal
  names `PATCH /users/me`. 2 now `/users/register/password` + `password` provider/env
  names kept / A `/users/register/email` (the build go's "ask back"). 3 effective
  `allowPublicRegistration`: now `GET /auth` only / A `/server/info` too. 4 invited
  user (1.6 A): now random argon2 password / A null until accepting (14 B allows null).

**Why:** today one provider per user (`authentication.ts:142`), one email, one auth_data.
**How to apply:** do not re-raise linking or S3 placement; see [[project_directus_pr749_c_rulings]].
- **Build landed 2026-11-30:** `30f0dcce3c..dc711cd684` (7 commits), renames `6d94a5fcdd`
  (`IDENTITY_PURPOSES`, `addIdentitySchema` left as is). Round-6 open choices, unruled,
  recommendation beside each: 1 add-with-password refusal, now Joi `"password" is not
  allowed` (reco) / A names `PATCH /users/me`; 2 register route, now
  `/users/register/password` / A `/users/register/email` (reco: SSO routes take the kind
  name); 3 invite, now random argon2 password (1.6 A) / A null until accepting (reco:
  1.2 gone, upstream behaviour). Dropped the agent's "/server/info lists providers": the
  app reads `GET /auth`, `/server/info` never listed providers.
- **Ruled 2026-11-30 (jean):** 16 A, overturning 10 A: a password reset on an account
  with a null password is allowed when it holds an email identity, and the reset sets
  its first password (UX). Round-6 1 A (refusal names `PATCH /users/me`), 2 A
  (`/users/register/email`), 3 A (an invited user's password stays null until
  accepting). Not built yet: awaiting an explicit go. jean asked to confirm that an
  account with an email identity and no password cannot log in by password without an
  invite or a reset: confirmed (`local.ts:57` refuses a null password, a register on a
  held address is refused by 9 A); other ways in: an SSO identity then `PATCH
  /users/me`, an admin setting `password`, the CLI `users passwd`, a static `token`.
- **Ruled 2026-11-30 (jean):** 3 A: the env flag is `AUTH_EMAIL_ALLOW_PUBLIC_REGISTRATION`.
  jean: no reference to a provider named `default` may remain ("it has no meaning"), so
  the built-in local provider is renamed `email` (`DEFAULT_AUTH_PROVIDER` api `'default'`,
  app `'local'`, migration `DEFAULT_PROVIDER`, `AUTH_DISABLE_DEFAULT`, `disableDefault`).
  Not built: awaiting a go. Open: Rule 4 (how `email` is switched on: now
  `AUTH_DISABLE_DEFAULT`, A listed in `AUTH_PROVIDERS`, B on unless
  `AUTH_EMAIL_ENABLED=false`); autoreview Rules 1-2; jean asked whether providers could
  be core extensions like `packages/core-extensions/subscriptions` (#680) — this
  reopens round-6 Rule 2 ("driver list closed"), answered as a separate issue.
- 2026-11-30, Rule 4 A + login route: jean "align the email provider with the others in
  terms of env var / config"; "/auth/login/email should be preferred above /auth/login
  even if it requires patching the sdk"; one consumer only, no upstream compat. Built
  be5e1c2d7a..d12d6a2e72: provider `email` (`EMAIL_AUTH_PROVIDER`) on only when listed
  in `AUTH_PROVIDERS` with `AUTH_EMAIL_DRIVER=local` (env defaults `['email']`/`local`);
  `/auth/login` removed, SDK default `/auth/login/email`; `AUTH_DISABLE_DEFAULT` refused
  at boot; `AUTH_EMAIL_ALLOW_PUBLIC_REGISTRATION`; app shows email forms only when
  listed. This settles autoreview Rules 1-2 as A. Open: stale-flag boot refusal,
  GraphQL/websocket login error when email unlisted, non-en locales `default_provider`.
- 2026-11-30, round 10: 1 A — the stale `AUTH_DEFAULT_ALLOW_PUBLIC_REGISTRATION` sits in
  `UNREAD_VARIABLE_ADVICE` (an undeclared `AUTH_*` var is NOT refused generically: `AUTH_`
  is left out of `CORE_ENV_VAR_PREFIXES` on purpose; a generic `AUTH_<NAME>_` refusal was
  rejected as it would block a configured-but-unlisted provider); 2 A — error code
  `INVALID_AUTH_PROVIDER_CONFIG` / `InvalidAuthProviderConfigError`; GraphQL/websocket
  email login with email unlisted keeps throwing it ("now is fine"). jean: rename every
  "Default" provider label in every locale ("email" is straightforward): the 64
  `default_provider` keys are gone, the label is `formatTitle('email')`. Built
  47b1c0b394, a5dc5f5bc9, 581b2585dc.
- 2026-11-30, queued: jean "once the pending changes are done, plz /pr-autoreview 772"
  (after CI on `581b2585dc`, then push the local memory commit `6c01c4219d`). CI on
  `581b2585dc` green (11 runs, blackbox included), `6c01c4219d` pushed,
  `/pr-autoreview 772` started in the background; no report seen at this handoff —
  don't launch a second one without checking. The core-extension-providers issue
  question is unanswered.
- 2026-11-30, autoreview of `5ddf66115c` done (9 fixed, 100.0%, comment 7282088312).
  Round 11 rulings, no build go yet: 1 B (empty `AUTH_PROVIDERS` reads as unset), 2 A
  (every reader trims provider names), 3 A (`AUTH_PROVIDERS=default` refuses the boot).
  7: jean "identity in sessions must not be nullable" (shares are oos #657, the
  consumer doesn't use them) — migration drops identity-less sessions, column NOT NULL.
  5: SSO-only "Sign up now" → empty `/register` is oos (SSO refused by default), filed
  as #622 point 2 and #777 point 4. 6: go `password` (driver `local` renamed; the
  driver may later check a username identity too; `local` refuses the boot with
  advice). 4 A (reco): logout deletes the session whatever the provider. 8 (removing
  an identity: move its sessions vs delete them): now, on jean's "follow your reco"
  (delete them via the FK cascade; a removed identity is often a compromised one;
  the last identity stays unremovable, 400). Nothing to build for 8.
- Round 11 built and pushed (jean "go", head `50e0c2c22d`): 1, 2, 3, 4, `password`, 7.
  Share login now fails on the NOT NULL (#657 point 3, its 2 bb scenarios `@skip`).
  Two more autoreviews, no choice left: `50e0c2c22d` (comment 7292941134), then
  "full and deep" → `2b7be0aa8a` (comment 7299100519; SDK `updateIdentity` →
  `updateMyIdentity`, the reviewer's call on an unreleased name). `codecov/patch` is
  red on both heads (93.97% vs 95%); CodeQL's redirect and rate-limit alerts were
  dropped as false positives. Then jean asked a third one, architecture only ("dry /
  kiss / single responsability / modularity (extensions...)"): running at this
  handoff, uncommitted `api/src` edits in the worktree are presumably its own. Open:
  unit tests up to 95% or not; the core-extension providers issue; the memory commit
  ([[feedback_classifier_blocks_public_memory_commit]]).
- 2026-12-01, architecture autoreview (head 6863d6a08b, comment 7304660943): jean
  ruled **2 A** (a `UserIdentitiesService` holds the identity rules, every writer,
  extensions included, goes through it) and **4 A** (`validateAuthProvidersEnv` in
  validate-env.ts refuses `default`, `local` and a non-`password` email driver before
  the DB connects). **3** reproposed against #680's core-bundle folding
  (`packages/core-extensions/*`, `defineBundleApi` + `defineEnv`): now / A statics +
  one map / B SSO drivers as core bundles via a new `defineAuthDriver`, password in
  core / C all drivers bundles. **1** reproposed inside the service (jean: "shouldn't
  this also be gathered in UserIdentitiesService?"): A service + app copy / B service
  SQL + `@directus/utils` pure pick. Not built: waiting for a go.
- 2026-12-01: jean ruled **1 B** (the SQL first-identity read in UserIdentitiesService,
  the in-memory pick once in `@directus/utils`, imported by api and app). **3**: leans B,
  first asked "what is the diff between a provider and a driver?" (answered: driver =
  code class, provider = named env instance of a driver; a bundle would register a
  driver, never a provider). Not built: waiting for a go.
- 2026-12-01: jean asked "why not naming them auth-protocol and auth-provider?" →
  Rule 5 proposed: now `driver` / A `protocol` (`AUTH_<P>_PROTOCOL`, `defineAuthProtocol`,
  `auth-protocol-<name>` bundles, `AUTH_<P>_DRIVER` refuses the boot) / B `method`.
  Recommended A. Provider keeps its name.
  jean then: "method would be more accurate to include password, right?" → yes, but
  it collides with `AUTH_<P>_CLIENT_TOKEN_ENDPOINT_AUTH_METHOD` (openid) and the HTTP
  `method:` in bb tables; proposed C `mechanism` (SASL word), recommended C.
  jean then: "cannot password be a protocol, it takes an id and a password?" → yes,
  same exchange as ldap (bind id+password → tokens); back to recommending A
  `protocol` (no AUTH_* or HTTP collision; only URL.protocol `https:`). Pending ruling.
- **5 → A `protocol`** (jean 2026-12-01: "let's keep protocol"). AUTH_<P>_DRIVER →
  AUTH_<P>_PROTOCOL, defineAuthProtocol, bundles auth-protocol-<name>. Not built yet.
  jean then asked if auth-provider-google bundles follow → proposed Rule 6: A no
  provider bundle (provider = env only; password stays core per 3 B), B preset bundle.
  Recommended A. Pending.
- jean 2026-12-01: auth-protocol-{openid,oauth2,saml,ldap} + ONE bundle of provider
  presets (env defaults). Proposed Rule 7: A explicit `AUTH_<P>_PRESET`, env wins
  over preset, unknown preset refuses boot; B preset picked by provider name.
  Recommended A; also name it `auth-provider-presets` (singular modifier). Pending.
- **7 → A** (jean 2026-12-01): `AUTH_<P>_PRESET` names the preset, env wins over it,
  unknown preset refuses the boot. Bundle name **`auth-provider-presets`** (ruled).
  Rule 3 reminded with protocol naming (arch8), B recommended. Pending.
- **3 → B + go** (jean 2026-12-01: "3 => B, go"). Build in #772: 2 A, 4 A, 1 B, then
  5 A (driver → protocol everywhere: env AUTH_<P>_PROTOCOL, GET /auth field, classes,
  api/src/auth/drivers → protocols; AUTH_<P>_DRIVER refuses the boot). 3 B + 7 A
  (auth-protocol-{oauth2,openid,saml,ldap} bundles via defineAuthProtocol,
  auth-provider-presets) = own PR after #772, blocked on #680 (core-extensions
  folding, still open 2026-12-01).
- **8 → A** (jean 2026-12-01): oauth2 and openid come into the tested scope (drop them
  from OUT_OF_SCOPE_AUTH_DRIVERS / out-of-scope-features.ts, #622 points become work);
  saml (#777) and ldap (#619) stay opt-in. No build go yet (queued after the 2A/4A/1B
  agent). jean asked re oauth2 email verification: answered from code — no standard
  claim, EMAIL_VERIFIED_KEY (S3, from #749) or the boot refuses while
  REQUIRE_VERIFIED_EMAIL is on; finding 1 A refuses an unverified email standing in
  for the identifier (401).
  jean then: "gh needs a dedicated driver on oauth2 adding the /user/emails check?"
  → proposed Rule 9: A `github` protocol extending oauth2 / B generic oauth2
  EMAILS_URL + EMAIL_PRIMARY_KEY, set by the github preset. Recommended B (github is a
  vendor, not a protocol); own issue, not #772. Pending.
  jean: "EMAILS_URL specific to GH or a standard?" → no standard (RFC 6749 defines no
  user info; OIDC userinfo + email_verified is the standard). Same shape only on
  bitbucket (is_primary/is_confirmed), gitlab has OIDC. Recommendation moved to 9 C:
  no code, github with IDENTIFIER_KEY=id + REQUIRE_VERIFIED_EMAIL=false. Pending.
- **9 → C** (jean 2026-12-01): no github code; github = oauth2 + IDENTIFIER_KEY=id +
  REQUIRE_VERIFIED_EMAIL=false, its email verified by Directus' own mail (point 20 A).
  **8 → go after the 2A/4A/1B agent** (then 5 A rename).
- **10 → B** (jean 2026-12-01): SSO-only + public_registration → the login page links
  /register only when a listed provider has a form (#622.2 / #777.4). No build go yet
  (fits the 8 A build). Open: #622.1 mock IdP fix with 8 A?, #622.3 router merge in
  #772 or with 3 B (reco 3 B), codecov, memory commit, sweep, tools promote.
- **go** (jean 2026-12-01): the 8 A build after the 2A/4A/1B agent = 8 A + 10 B +
  #622.1 (mock IdP refuses wrong client_id / client_secret / redirect_uri). **#622.3
  router merge goes with 3 B** (auth-protocol bundles PR), not #772.
- 2026-12-01 built 4 A `3629c1b47e`, 2 A `dc3a111bbd`, 1 B `2eff2e55be` + `95b0447179`
  (password login in one statement). codecov/patch 95.96% green; 16 bb count
  scenarios red (+1 identities select: UsersService and nested UserIdentitiesService
  both check the email) → Rule 11 asked: A drop UsersService's checks (reco) / B keep
  both, bump counts. Left: cache-events.ts:1838 own first-identity ORDER BY; no row
  lock on last-identity check outside removeIdentity. 8 A + 10 B + #622.1 agent started.
- 2026-12-01 Rule 11 → A: UsersService drops checkUniqueEmails/validateEmail on
  create; nested UserIdentitiesService holds them (3 identity selects, not 4).
  Accepted: password error now precedes held-address error. Fixes the 18 bb reds.
  Built after go.
- 2026-12-01 Rule 12 → A: with 11 A, an invalid/held address is refused by the
  nested identity after the users insert (rolled back): +1 settings select, +1
  users insert in 3 scenarios; accepted, count tables updated. Next: 5 A rename,
  then /pr-autoreview 772.
- 2026-12-01 Rule 13 → B: codecov/patch/blackbox becomes blocking, target auto
  (base blackbox project %, 72.91% today). Own CI PR, not #772; also make it a
  required check on hhh-dev and fix codecov.yaml's stale "label-gated" comment.
  #772 at 61.12% (423/692) needs ~82 more blackbox-hit lines to clear it.
- 2026-12-01 12 A landed `1f234a8eb0`: all blackbox shards green, `codecov/patch`
  95.33%; CodeQL red, the same 8 alerts as before. Weakest blackbox files:
  `services/authentication.ts`, `users.ts` refusals, `sso-identity.ts`, oauth2/openid
  routers.
- 5 A rename landed `a8110a4352`, `8208b0f80a`, `674038efbb` (head at this handoff),
  started before jean's "go 5 A rename" ([[feedback_design_qa_is_not_a_go]]); its CI
  and report not seen yet. `a8110a4352` also touches `codecov.yaml`, `renovate.json`
  and the PR's migration (58 files): check those hunks before relaying; #780 edits
  `codecov.yaml` too.
- Queue (jean: "11 => go before review", "once done /pr-autoreview 772", "#772 must
  clear it"): rename report → blackbox scenarios up to `patch/blackbox` auto →
  `/pr-autoreview 772`. No merge ask for #772.
- #780: jean "merge #780 once green"; no autoreview has run on it, so asked A
  (`/pr-autoreview 780` first, then merge) / B (merge unreviewed). Unanswered; #780
  open at this handoff (head `9c5ea33228`).
- 2026-12-01 13 B built as PR #780 (codecov.yaml only). hhh-dev has NO branch
  protection/ruleset: "blocking" = red check, not a GitHub merge refusal. jean:
  #772 must clear codecov/patch/blackbox (auto) before merge → blackbox scenarios
  on #772 after the 5 A rename, before /pr-autoreview 772.
- 2026-12-01 5 A rename built: a8110a4352 (58 files), 8208b0f80a (AUTH_<P>_DRIVER
  boot refusal), 674038efbb, 8671c3ed49 (AUTH_*_DRIVER stays declared in
  env-var-declarations so the refusal reads it). CI green but CodeQL (base alerts);
  codecov/patch 95.42%, patch/blackbox 62.03%. #772 touches codecov.yaml:55 comment
  that #780 rewrites → conflict on base sync, take #780's text. Blackbox-coverage
  agent started (target ≥73%).
- #780 later on 2026-12-01: not behind its base; red again after a failed-jobs rerun
  ([[project_directus_bb_branch_audit]]), whole blackbox run rerun, result not seen.
  Merge still held on the unanswered autoreview-first question.
- 2026-12-01 later: blackbox agent pushed `9be0a24b94` to #772 (scenarios in
  `singular-write-users-updates.feature`, ~80-90 lines estimated vs ~79 needed); CI and
  `patch/blackbox` not seen. Unverified assumptions: two `token` query values arrive
  as a list; the test instance configures no `mockoauth` provider. Next: per-file
  coverage, then `/pr-autoreview 772` if ≥73%. Open, asked: "driver" → "protocol" in
  the `core-env-var-prefixes.ts:8` comment? #780 rerun watch exited, result not read.
- 2026-12-01 later still: #780 fully green after the whole rerun (95 checks, not behind
  base); merge still held on the autoreview-first question. The #772 coverage agent
  found identity writes through `/items/directus_user_identities` (create, set
  `primary`, delete) not flushing the response cache; fixed, tests `2eb15afb0a` then
  fix `9cc479babc` (head). Its brief said report behaviour bugs as choices; the session
  let the fix run (only one fix fits, ruling 3 A) and told jean "say stop" to treat it
  as a choice: no answer yet, not a jean ruling. CI with blackbox on `9cc479babc` and
  the agent's report (with a new "Rule 14" choice, content not seen) pending; it posts
  no comment or marker on #772 (not the autoreview). SQLite ASCII-only `LOWER()` =
  #610 point 28.
- 2026-12-01, `9cc479babc` checked: all checks green but CodeQL (base alerts),
  `patch/blackbox` 73.93% (needs 72.91%), `codecov/patch` 95.56%. `/pr-autoreview 772`
  started (architecture, DRY, KISS, SRP, extension modularity); no report yet.
- **Rule 14, asked 2026-12-01, unruled:** two simultaneous `/items` DELETEs of an
  account's two identities. now = both pass, the account holds none / A (recommended) =
  one transaction with `FOR UPDATE` as `removeIdentity` locks, the second refused as
  the last identity. Not built; its bb "requests run all at once" step has no sibling.
- Older bugs #772 touches, listed to jean, no issue filed or asked for yet:
  `AUTH_*_PROTOCOL` matched case-sensitively; a listed provider with no protocol only
  warns; no protocol allow-list; identity `kind` matched exactly (`EMAIL` passes the
  unique check); extension filter hooks run after the identity checks; `emailOf`
  (`utils.ts`) swallows every error.
- 2026-12-01 Rule 14 → A: two concurrent DELETEs through /items of an account's
  identities lock the account's identities (one transaction, FOR UPDATE, as
  removeIdentity does); the one committing second is refused "The identity
  "<id>" is the account's last identity". Not built yet (no go; autoreview
  running on the branch).
- 2026-12-01 Rule 30 → A: AUTH_<P>_PROTOCOL holding a value no protocol is
  ("OpenID") refuses the boot naming the allowed values (today: warned, provider
  dropped). Pre-existing; not built yet. Rule 31 (listed provider, no protocol)
  open: jean asked whether a bare-listed provider has a preset (it has none in
  this fork). core-env-var-prefixes.ts:8 "driver" stays (covers storage/email).
- 2026-12-01 Rule 31 → A: AUTH_PROVIDERS listing a provider with no
  AUTH_<P>_PROTOCOL refuses the boot ("bad env var fails the boot" rule; no
  presets exist). Today: warned, provider dropped. Not built yet (no go).
- 2026-12-01 autoreview rulings (#772 head ccfccaf970): 15 → B (callers hand the
  stored identity row: sso-identity passes knownIdentity, refresh writes pass
  auth_data only; UserIdentitiesService flushes only when kind/value/primary/user
  change; no statement added). 16 → A (UsersService.updateGroups drops
  refuseIdentitylessUsers / checkEmailIdentityValues / refuseNonBooleanPrimary;
  the nested UserIdentitiesService refuses alone, one message per rule; check a
  list replace swapping the last identity still passes). 17 → A (unflag of the
  account's other identities moves into UserIdentitiesService.updateGroups, so
  /items and nested users PATCH get it). Not built yet (no go).
- 2026-12-01 14 A, 15 B, 16 A, 17 A, 30 A, 31 A built (bfa6212441, fc736db6e7,
  2c33c5dfa9). 17 A unflags through UserIdentitiesService.updateMany, so the
  identity update hooks still fire. Rule 32 → now: 15 B flushes when the payload
  NAMES kind/value/primary/user, not when the stored value changes; a repeated
  value over-flushes, never stale. No stored-row read, no MutationOptions field.
- Rule 34 withdrawn (2026-12-01, jean: "directus_users.email has been dropped
  normally"): ItemsService('directus_users') dropping a removed key via pick() is
  the upstream drop-unknown-field behaviour on every collection, not #772's. jean:
  "we don't care, it is the consumer responsibility": no PR bullet, no issue.
- **State at `d8d54acbf4` (2026-12-01):** #780 MERGED (`b8898c9d1f`, so
  `patch/blackbox` blocks on the base). #772 autoreview done: no code finding, one
  PR-body fix, 100.0% of added lines, comment 7314770409, CI green but CodeQL.
  NOT merged; merge needs jean's ask. This supersedes the older "#780 open",
  "not built" and "blocked on #680" notes above.
- **3 B + 7 A go, no longer blocked on #680** (jean 2026-12-01: "simply copy the
  same folding as subscriptions pr one and attack it in a pr stacked on 772 now.
  Once opened /pr-autoreview it pls"): background agent in worktree
  `auth-protocol-extensions`, branch `v11.10.1-feat/auth-protocol-extensions` off
  #772's head, PR targets #772's branch. #680's core-bundle loading files are
  copied identical (whichever merges second merges clean); only a google preset
  (openid) unless the code justifies more; #622.3 router merge goes with it; its
  new choices start at Rule 50. After it opens: `/pr-autoreview` it. No PR seen yet.
- **35 → A** (jean 2026-12-01, after asking whether the logic is well split between
  UsersService and UserIdentitiesService): identity-only operations (they read or
  write only `directus_user_identities`) belong to UserIdentitiesService. Move
  addEmailIdentity, requestIdentityVerification, verifyIdentity →
  verifyEmailIdentity, spendVerificationMail, mailIdentityVerification,
  updateIdentity → updateAccountIdentity, removeIdentity → removeAccountIdentity
  there, one shared lockAccountIdentity for update/remove, drop the 3
  pass-through wrappers (checkUniqueEmails, validateEmail,
  checkEmailIdentityValues); getUserByEmail stays on UsersService (it reads the
  user's password/role/status, an account read for invite/reset/register); keep the early uniqueness check (refuses before the mail
  quota is spent). No route, response or message change. UsersService keeps the
  account's rules (password, invite, register, reset, sessions, users-payload
  guards). jean picked A (inside #772, autoreview resets) over the recommended B
  (stacked follow-up PR). Built 2026-12-01; tests moved to
  user-identities.{email-identity,update-account-identity,
  remove-account-identity}.test.ts. #772 needs a new autoreview before any
  merge.
- **36 → keep** (jean 2026-12-01): getUserByEmail stays on UsersService, as the
  35 A build left it: it reads directus_users password/role/status, every caller
  is an account flow (invite, reset, register). Not readAccountByEmail on the
  identities service. Next choice on #772 is Rule 37 (#782 uses 50+, its
  autoreview 60+).
- **2026-12-01, later:** 35 A pushed (21bdc63781, test mock a7aba9665d; green CI
  not seen). The 3 B + 7 A PR is **#782**, stacked on #772, base merged into it,
  head `a453c840d1`, CI running, not merged; `/pr-autoreview 782` asked, waiting
  on that CI, its choices numbered from Rule 60. Its preset blackbox scenarios
  never had a right-reason red run (fix push cancelled it); rerunning
  `387ecf3bf6` is jean's call.
- **#782 Rules 50-53, asked 2026-12-01, unruled** (A recommended on all four;
  gherkin in the builder's report): 3 B is NOT built, #782 ships only the protocol
  registry + presets, because oauth2/openid/saml/ldap each import 17-21 api modules
  and a bundle reaches no api internal at runtime. 50 now direct imports / A a
  protocol kit on the extension context (`context.auth`), protocols move to
  `core-extensions/auth-protocol-<name>`. 51 now every auth env refusal runs after
  the DB check + extension load / A only preset- and registry-dependent ones run
  late. 52 now a preset giving ldap or saml escapes the out-of-scope check / A
  check again after presets apply. 53 now two SSO routers (#622.3 deferred) / A one
  `createSsoAuthRouter`, built with 50 A.
- **#772 Rules 37-38, asked 2026-12-01, unruled** (autoreview at `1bcbfd3a1e`,
  100%, comment 7317279448): 37 the identities read the migration grants an
  `email` reader, now `kind,value` unfiltered / A email rows only / B email rows by
  value + SSO rows by provider_email (recommended). 38 a link callback for a user
  suspended since the link start, now links / A refuses `UserSuspendedError`
  (recommended). Also fixed: down() refuses a shared SSO identifier, link retry
  re-signs its cookie (26 C); `SsoProfile.emailVerified` removed; renames
  `FLOW_PURPOSES`, `isAccountCreatorIdentity`, `linkUserId`,
  `systemIdentitiesService`. #782 merged `1bcbfd3a1e` (head `432d6e0e`).
- **#782 Rule 60 → A, ruled 2026-12-01:** `/fields` choices for
  `directus_user_identities.kind` read `getSystemFieldRowsWithAuthProviders()` per
  read (as get-schema.ts), so a preset-only provider is listed by every process.
- **Ruled 2026-12-01: 37 B, 38 A (#772); 50 A, 51 A, 52 A, 53 A (#782).**
  37 B: the migration grants an `email` reader two identities rows, `kind,value`
  on `kind _eq email` and `kind,provider_email` on `kind _neq email`; the SSO
  subject stays hidden. 38 A: the link callback refuses a non-active link user
  with `UserSuspendedError` (redirect `?reason=USER_SUSPENDED`), nothing linked.
  50 A: protocol kit on the extension context (`context.auth`), oauth2/openid/
  saml/ldap move to `packages/core-extensions/auth-protocol-<name>`, core keeps
  password. 51 A: only preset/registry-dependent auth refusals (7 A preset, 30 A,
  31 A) run after the extensions load; renames + email protocol stay before the
  DB. 52 A: the out-of-scope check runs again after the presets apply. 53 A: one
  `createSsoAuthRouter` for oauth2 + openid, built with 50 A (#622.3).
- **Built 2026-12-01:** #772 head `bc5f5cdd42` (37 B + 38 A, 100%). #782 head
  `598462acdc` (50-53 A, patch cov 98.38%; blackbox shard 2 red twice, builder
  rerunning once). Open on #782: Rule 54 (Docker image ships the 4 protocol
  bundles? now none / A all four), Rule 55 (53 A made oauth2 take openid's
  callback: a bad flow cookie redirects INVALID_CREDENTIALS, was 401; A keeps 401).
  Next: #772 Rule 39+, #782 builder 56+.
- **Ruled 2026-12-01: 55 now** (#782): oauth2 keeps openid's callback behaviour
  from the shared router (bad flow cookie → 302 `?reason=INVALID_CREDENTIALS`).
  #782 head `ae20802e67` green but CodeQL (2 rate-limit alerts, same handlers).
  54 reopened: jean needs google, discord, email, maybe apple = openid + oauth2 +
  password only; proposed 54 B (image ships oauth2 + openid, saml/ldap opt-in).
- **Ruled 2026-12-01: 54 B** (#782): the Docker image ships the oauth2 + openid
  protocol bundles only; saml (#777) + ldap (#619) stay opt-in, installed by the
  deploy. Sent to the #782 builder to build (red first).
- **Built 2026-12-01:** #782 head `d787852559`: 54 B (image ships oauth2, openid +
  presets bundles via `packages/core-extensions/image-bundles.json`, `link:` deps;
  no CI builds the image, Dockerfile loop checked by hand only). Autoreview 100%
  (comment 7328286632), fixed verifyPassword instanceof → isDirectusError across
  bundles. CodeQL #102/#103 = moved #10/#11/#14/#15 (open on base); limiter off by
  default, so #67's dismiss reason does not hold. Open: 56 (presets in image), 61
  (empty AUTH_<P>_PROTOCOL beside a preset), 62 (preset string 'false'), 63 (log
  text), 16 renames awaiting go. #627 gained points 5-6 (reload, partial bundle).
- **Ruled 2026-12-01 (#782):** 56 now (image keeps the presets bundle), 61 B (empty
  AUTH_<P>_PROTOCOL beside a preset refuses the boot by name), 62 A (preset strings
  cast like env strings). Sent to the builder. 63 open: jean asked to name the
  provider in the log; proposed 63 B = every SSO log line "[<protocol>:<provider>]".
- **Ruled 2026-12-02 (#782): 63 B** — every log line of the shared SSO router and
  the 4 protocol bundles starts "[<protocol>:<provider>]" (e.g. "[openid:google]
  Couldn't verify the flow cookie"), lines without a prefix get one. Sent to builder.
- **Go 2026-12-02 (#782): rate-limit the auth routes in #782 itself.** Registration
  limiter (5/60 s per IP) on SSO register callback + POST /users/register/ldap, one
  budget with /register/email; new RATE_LIMITER_AUTH_* (default on, 25/60 s) on SSO
  start + callback (all purposes) and SAML. CodeQL #102/#103 stay undismissed
  (later ruled: dismiss once limited by default; done, see
  [[project_directus_codeql_rate_limiting_sso]]).
- **Ruled 2026-12-02 (#782): 64 A** — a SAML register at the login's ACS spends 1
  token of the registration budget (shared per IP with /register/email and the
  SSO register callback). Sent to the builder.
- **Go 2026-12-02 (#782): finding 16, all 7 renames** — protocolPrefix→protocolName,
  flowState→flowCookiePayload, knownNames→offeredNames,
  mountIdentityRouters→mountLinkAndRegisterRouters,
  PROTOCOL_BUNDLES_PATH→CORE_EXTENSIONS_PATH, awaitedFiles→awaitedBeforeFiles,
  createOpenIDAuthConfig→createOpenIDAuthProtocol (oauth2 twin too if same shape).
  To a Sonnet agent once the 64 A build and the fa02748c47 autoreview are done.
- **Ruled 2026-12-02 (#782): 65 → 100, 66 A, 67 A** — RATE_LIMITER_AUTH_POINTS
  defaults to 100; a callback past the auth budget redirects to
  PUBLIC_URL/admin/login?reason=REQUESTS_EXCEEDED like its other failures;
  RATE_LIMITER_REGISTRATION_KEY_PREFIX defaults to its own prefix
  (rlflx-registration). Same message: sync #772 with hhh-dev, then MERGE #782
  once fully autoreviewed (100%) and green — an explicit per-PR merge go for #782
  only, not #772.
- **Ruled 2026-12-02 (#782): 68 A, built in #782** — a register callback (sso
  register, SAML ACS register flow) past the REGISTRATION budget redirects to
  PUBLIC_URL/admin/login?reason=REQUESTS_EXCEEDED like 66 A; the API routes
  (/users/register/email, ldap) keep their 429. Finding 23 (feature row alignment)
  goes with it. Then merge #782 (go stands).
- **Merged 2026-12-02: #782 into `v11.10.1-feat/multi-identity`** as `9c923a70ed`
  (head `ade414885f`, 100% autoreviewed, CI green, behind_by 0). The merge was done
  by the autoreview fork, which had inherited the merge go, not by the coordinator.
  #772 stays open; it needs its own go.
- **Ruled 2026-12-02 (#772): 69 now** — CodeQL #76 (missing rate limiting on GET
  /users/identities/verify-email) dismissed "won't fix": the token is a JWT signed
  with SECRET, checked before any DB read, so a forged one answers 403 whatever the
  count; a 429 would only reveal the limiter. No limiter added.
- **Merged 2026-12-02: #781 into hhh-dev** as `05ea982dc0` by the coordinator
  (100% autoreviewed, green, behind 0); #772 synced after it as `040e07d686`.
- **2026-12-02, jean: #772 is "definitely not ready" to merge — stop asking.** No
  merge prompt, no "needs its own go" line in reports, until jean raises it.
  Same message: go for a scoped autoreview of the memory files left uncovered.
- **Ruled 2026-12-02: 71 → wider than A** — every future PR sticks to non-oos
  features, not only #782/#772; the #782 scope memory became
  feedback_directus_non_oos_scope_every_pr.
- **Ruled 2026-12-02 (#772): 70 A** — an sso start route (`/auth/login/<p>`,
  `/users/me/identities/<p>`, `/users/register/<p>`) past the auth budget redirects
  to PUBLIC_URL/admin/login?reason=REQUESTS_EXCEEDED like the callbacks (66 A,
  68 A): `sso-auth-router.ts:97` takes `checkCallbackRateLimit`. oauth2/openid
  only; the SAML start route filed as #777 point 5 (ruling 71). Built: tests
  `97b218ae99` (red: 3 unit starts, bb `GET /auth/login/corp` 429 vs 302), fix
  `8ec28957d6`, CI green except CodeQL #106 (same start-route false positive,
  dismissal needs jean's hand: auto mode refuses it).
- **2026-12-02 (#772): the 3 "predating" dropped findings are gone on head
  `43f6049e12`** — jean ruled them into #772; checked, none reproduces: a first
  SSO login no longer creates a user (`loginSsoIdentity` refuses, 26 C), so no
  race; `verifyPassword`'s skipped provider only matters for LDAP (oauth2/openid
  `verify` refuses a passwordless account anyway) → #619 point 8; the email no
  longer syncs to a unique column (`provider_email` not unique). Do not re-raise.
- **Ruled 2026-12-03 (#772, round 14 security choices): 79 B, 80 C, 82 A',
  83 A, 84 A; 81 C (go + built).** Others not built yet (a ruling is not a build go).
  - 79 B — a non-admin create on directus_user_identities is refused outside a
    nested users write. Why (jean): the user is the aggregate of its
    identities (DDD), an identity is never written on its own.
  - 80 C (jean's own) — no revert of a directus_user_identities revision at
    all: `/utils/revert/<rev>` refuses it, whoever asks.
  - 82 A' — the primary flag is refused on an unverified identity, unless the
    account has no verified identity: then the first (oldest) one wins.
  - 83 A — lookups compare LOWER(value) = LOWER(?), postgres folds both sides.
  - 84 A — up() refuses, naming the password users holding an
    external_identifier or auth_data the migration drops.
  - 81 C (ruled 2026-12-03, BUILT 4d45ee6626) — the register email filter
    input is `{ email, email_verified }`. SSO: isEmailVouched(raw claim), so
    false when AUTH_<P>_REQUIRE_VERIFIED_EMAIL=false let an unproven address
    in: the consumer developer owns that check in the filter. Password:
    `public_registration_verify_email` (the mailed link proves it). Gotcha: a
    filter on a key the input lacks passes `_eq` — test the refusing case.
- **Ruled 2026-12-03 (#772): 78 D, 90 now; 88 A' agreed in principle.**
  - 78 D (jean: KISS) — `provider_email` becomes `email`, filled on every
    row (an email row copies its value); the migration rewrites
    `_eq $CURRENT_USER.email` → `_in $CURRENT_USER.identities.email`. An
    unverified address matches too: filtering on verified addresses is OOS.
    Why not a verified test: `$CURRENT_USER` is read by `readOne(user,
    { fields })` (fetch-dynamic-variable-data.ts), a field list, no filter.
  - 90 now — an admin `POST /users` may set `verified: true` (import flows
    need it), as upstream let an admin set email/provider freely.
  - 88 A' — a permission grant never writes an identity; the email kind's own
    endpoints (register, /users/me/identities, invite) do, like the SSO
    protocols. Invite is left alone: the multi-role PR reshapes it.
  - 86 waits on 78/88 being built.
- **Ruled 2026-12-03 (#772): 91 A', 86 C'.** Not built (no build go).
  - 91 A' — directus_user_identities gains `date_verified` + `user_verified`
    (the system trail words date_<verb>/user_<verb>). The api fills them
    (now, the requester; null for a flow: mail link, SSO login) only when the
    payload leaves them out: an admin import may send both, null included.
    Why (jean): forcing the importing admin would overwrite the old system's
    proof; the importer is in directus_activity anyway. `verified` stays,
    kept consistent with `date_verified`.
  - 86 C' — up() moves a directus_users read rule on "email" onto
    `{"identities":{"_some":{"email":<rule>}}}`, and refuses while a create
    rule on "email" remains, naming the permission ("drop the rule, then
    migrate"): under 88 A' a non-admin sends no identities, so it is dead.
    Consumer effect: a public POST /users register moves to /users/register.
- **BUILT 2026-12-03 (#772 build go): one red test commit, then one fix
  commit per ruling.**
  - 78 D BUILT f30c4d22fa — the rewrite matches only the exact
    `{"_eq":"$CURRENT_USER.email"}` node; other `$CURRENT_USER.email` uses stay.
  - 79 B BUILT 08d2fcb11c — reason "Only the register, login and invite
    flows write an identity" (shared with 88 A').
  - 80 C BUILT 212ff7cc24. 82 A' BUILT 7ec5198a6b. 83 A BUILT 29fdc71c98.
  - 84 A BUILT 040d54836a. 86 C' BUILT 26103d4821 (read rules only move).
  - 88 A' BUILT 28c10f6eb9 — invite was built after all (build directive):
    a non-admin's role+status go through processPayload, the system writes.
  - 91 A' BUILT 4cdd3f56f8. Choice 92 raised: verified vs date_verified
    disagreeing in an admin payload is not refused.

## Ruling 93 B' (jean go 2026-12-03, BUILT test ca5e25efa0 red, fix 6c79f26bc8; CI green c8c02904a1)

- An SSO row's unvouched `email` joining `$CURRENT_USER.identities.email` is NOT a
  takeover (a link only attaches to eve's own account); the risk is read access via a
  consumer's email filter. jean pushed back on severity; verified-email filtering stays
  non-critical.
- **Ruled B':** the existing `AUTH_<PROVIDER>_REQUIRE_VERIFIED_EMAIL` (default on, today
  gates only the register at `sso-identity.ts:230`) also decides what a link (`:194`)
  and a login (`:391`) store: on → unvouched email stored null; off → stored as today.
  No new setting.
- Autoreview round 15 also fixed 79 B (`8505095614`): dropped `this.nested.length === 0`
  exemption, every non-admin create on `directus_user_identities` refused. A user delete
  runs 2 selects on that table (CASCADE `user` + SET NULL `user_verified`) by design.

Seed lesson (c8c02904a1): 82 A' oldest-tie on same date_created falls to uuid order;
a bb scenario flagging primary must seed verified rows or it flakes 50/50.

## Ruling 92 C (jean 2026-12-03, BUILT test 8541d09cac red, fix b6b9220fea; update path test 0c4a20e621 red, fix e8ad17b173, CI green)
A payload with verified: false and a date_verified (or user_verified) is refused 400:
"Invalid payload. An unverified identity holds no \"date_verified\"." Admin included.
Built as `refuseUnverifiedVerificationRecord` in user-identities.ts: create refuses a
row with verified !== true; update refuses only when the payload sends verified false.
Update check runs for every caller: an accountable update is already refused for
sending "verified" (only "primary" patchable), so 92 C there guards the system write.
Payload-level only: an update sending date_verified alone onto an unverified row passes.

## Ruling 88 invite A (jean 2026-12-03, BUILT test 8541d09cac red, fix b6b9220fea, CI green e8ad17b173)
A non-admin invite's system write logs its directus_activity (and revision) under
the inviter, as a create by <inviter>. Built: createInvitedUser writes with
`{ ...this.accountability, admin: true }` instead of null, after processPayload.
A red unit job also fails "Blackbox branch audit" (no api-unit-coverage artifact).

CodeQL #84 #85 #86 #88 (js/missing-rate-limiting) dismissed false positive on
jean's go 2026-12-03: limiters mounted app-wide in app.ts before /auth, /users.

## Ruling 94 A (jean go 2026-12-03, BUILT test 0cd53f2977 red, fix e201f61e4c, CI green 913f60bdcb)
$CURRENT_USER.identities.verified_email: no column; fetch-dynamic-variable-data reads
identities.email + verified, sets verified_email = verified ? email : null. Only the
variable sees it (a plain read of the field is refused). C (email null until proven)
rejected by jean: it would depend on REQUIRE_VERIFIED_EMAIL. SSO rows are verified:
true, so their verified_email still follows 93 B' (env on -> null for unvouched).

Autoreview round 16 (2026-12-03, head c9de8e02c1): 94 A follow-up, `verified` joined
FLUSHING_IDENTITY_KEYS (test ce9568f949 red, fix b206904acf): a mailed verification
or accepted invite wrote `verified` alone and flushed nothing, so a cached
`$CURRENT_USER.identities.verified_email` filter context stayed null until TTL.

## Ruling 95 now (jean 2026-12-04; kept as built, b206904acf + bb c2d53c3770)
Accepting an invitation while a policy filters on `verified_email` flushes the
response cache. Option A (keep the cached read, stale until TTL) is rejected for
good: "stale until TTL" is never an acceptable option, see
[[feedback-stale-cache-is-high-severity]] in `~/.agents`.

## Ruling 101 A (jean 2026-12-04; built, tests 0db4dc7948)
An account's flagged `primary` identity is never dropped: deleting it is refused 400
"...: flag another one primary first", unflagging it (`PATCH primary:false`) 400
"...: flag another one primary instead". Switching = PATCH `primary:true` on the new
one (Rule 17 A unflags the old). Jean's reason: "more strict and more consistent".
Still allowed: user delete (FK cascade), a consumer deleting identities through a
generic ItemsService (0 identities is valid), no DB guard. Creation flags none by
itself, so an account may hold identities and no primary: the "no primary -> oldest"
fallback (`FIRST_IDENTITY_ORDER`, `findFirstIdentity`) stays live.

## Open 99/100 (jean 2026-12-04, unruled)
99: `primary_email` would be a COMPUTED read-time field on directus_users, never a
column (jean's view). Needs cache tag on directus_user_identities, 400 in filter/sort,
read access on identities.email. 100 (null vs first identity holding an email when the
primary has none) awaits a ruling. Not a build go.

## Ruling 102 B (jean 2026-12-04; settled, NOT a build go yet)
An account holding identities holds exactly one flagged `primary`, checked on every
write, not only on create. Payload with 2+ identities and none flagged -> 400 (the
admin/import/extension sending it is responsible); 2 flagged -> 400 with an own
message, not the partial-index error. A single identity in the payload is flagged
by the server (jean: "respects idempotency"), and so is the first identity added to
an empty account (`POST /users/me/identities` writes `primary: false` today; SSO link
`sso-identity.ts:188` to check). Server create paths (invite, register, SSO register,
CLI) already flag theirs. Blast radius: bb fixtures posting 2+ nested identities with
no `primary`. Message text unruled. Once built, the "no primary -> oldest" fallback
of 101 A only serves legacy rows and generic-ItemsService writes.

## Ruling 98 C (jean 2026-12-04; settled, NOT a build go yet)
20261127A rewrites display templates on the dropped `directus_users.email`
(`{{email}}`, `{{user.email}}` in `directus_fields` display options) to
`{{…identities.email}}`, not `.value` (an SSO identity's value is its subject id).
If 99 A is built, a relational template in a consumer collection should target
`{{user.primary_email}}` instead, while the users list keeps `identities.email` (jean:
"multiple addresses shown in the users lists, primary_email enough in consumer models").

## Rulings 99 A + 100 B (jean 2026-12-04; settled, NOT a build go)
99 A: `directus_users.primary_email` is computed at read time, no column (filled like
`withVerifiedEmail`; cache tag on `directus_user_identities`; refused in filter/sort
with a 400 naming it; read gated on `identities.email`). Users lists keep
`identities.email` (all addresses); consumer models use `primary_email`.
100 B: `primary_email` = the first identity holding an email, primary first
(`FIRST_IDENTITY_ORDER`), so an email-less SSO primary (GitHub private email, Discord
phone account) does not null it. Null left only for an account with no email at all
(0 identities only reachable through a consumer's soft delete; 23 A refuses create).
Rejected for core: dropping identities on `status: archived` (archive is reversible;
an unarchived 0-identity account is a bug per 23). Asked next: 103 primary_identifier.

## Ruling 103 A (jean 2026-12-04; BUILD GO)
`directus_users.primary_identifier`, computed at read time like 99 A: `primary_email`
(100 B) else `<kind>:<value>` of the first identity (`FIRST_IDENTITY_ORDER`), e.g.
`github:octocat`. Null when the reader can't read that identity's `value` (the migrated
grant exposes only `kind,email` of an SSO identity to others). `userName` (api + app)
falls back to it in place of "Unknown User", overturning "an SSO identity's value is
never shown". `primary_email` stays for mailing. Name kept despite `IDENTIFIER_KEY` /
`external_identifier` meaning the provider subject: pairs with `primary_email`.

## 103 A built (dcb0c4d12c tests, febbdf6a0f feat, 0c14d589aa fixes; CI green) + 104 now
104 now (jean 2026-12-04): `fields=*` on directus_users leaves `primary_email` /
`primary_identifier` out (a join per listed user otherwise). Open: 105 (migration identity
grant gains `id,primary,date_created`; reco now), 106 (app access grant hides an own SSO
identity's `value`, so a non-admin owner reads own `primary_identifier` null: 103 A wrong
for owners; bb ran as admin; reco A = owner reads own value), the 400 text, gaps: writes
drop the fields silently, policy filter on them 500, search ignores them, one test never red,
20261127A grants identities from a policy's FIRST users read permission only (l.251).

## 109 B + 110 B, build go (jean 2026-12-04)
107 A (no identity grant for any non-admin) dropped: jean wants identities readable by
policies that had the matching column, not by everyone. 109 B: 20261127A maps each old
users read column on its own: `email` → identities + `primary_email` + email-kind rows
(value,email) + other kinds without value; `external_identifier` → identities + other
kinds' `value`; `provider` → identities `kind`; `primary_identifier` only when email AND
external_identifier were read. 110 B: a computed field whose identity fields the reader
lacks is 403, never a silent null. 105 follows (id,primary,date_created granted: the
order needs them). 108 moot. Still open: 106 (owner's own SSO value), the 400 text, gaps.

## Ruling 106 A (jean 2026-12-04; settled, NOT a build go yet)
The app-access system grant reads `value` on the owner's own non-email identities too
(own SSO login visible to the owner; others still per 37 B / 109 B), so a non-admin
SSO-primary owner reads their own `primary_identifier`.

## Open 111 + 102 B texts (2026-12-04, unruled)
111: filter/sort on `primary_email` needs an AST node for a SQL-computed field (today it
is filled in JS by `fillPrimaryIdentityFields`, so the 400 stays). Reco: keep the 400,
file the subquery (A) as its own issue, too big for #772. Filtering on any address
already works via `filter[identities][email]`. Still open: the 400 wording, the 102 B
two message texts + build go, gaps 1-4 (writes drop silently, policy filter 500, search
ignores, one test never red).

## 111 keep 400 + 102 B texts (jean 2026-12-04; 102 B NOT a build go yet)
111: filter/sort/group/aggregate on `primary_email`/`primary_identifier` stays a 400,
text ruled: `Invalid query. "primary_email" of "directus_users" is computed after the
read, so it can't be filtered, sorted, grouped or aggregated.` SQL-subquery support
filed as #792. 102 B texts ruled: none flagged → `Invalid payload. An account with
several identities flags one of them "primary".`; two flagged → `Invalid payload. An
account flags only one of its identities "primary".`

## Build go 102 B + 106 A + gaps (jean 2026-12-04 "go for 1, 2, 3")
Go given for 102 B, 106 A and gaps 1,2,4,5, queued behind the 109 B + 110 B build
(tests pushed `c6e823d4e9`, CI red expected until the fix lands). Gap 1: a write
carrying a computed field → 400, text proposed `Invalid payload. "primary_email" of
"directus_users" is computed from the identities, so it can't be written.` (unruled).
Gap 2: policy filter naming a computed field → the ruled 400, not 500. Gap 3 `search`
needs jean's choice: now (no address match) vs A (also matches `identities.email`).
Gap 5: `User` type gets both fields; bb statement-count scenario if countable.
Built and green on 694dd12d96 (2026-12-04). Open after the build: 112 the gap 1
(C1) text, 113 search vs identities.email, 114 a new identity flagged primary on an
account holding one (now RECORD_NOT_UNIQUE), 115 unflagging the only primary (101 A
text vs 102 B text).

## Rulings 112-115 (jean 2026-12-04 "112 => A. 113 => A. 114 => B. 115 => now.")
Not a build go. 112 A: C1 text `Invalid payload. "primary_email" of "directus_users"
is computed from the identities: write the primary identity instead.` 113 A:
`?search=` on users also matches `identities.email` (value not ruled). 114 B: a
new identity created `primary: true` on an account holding a primary → 400
`Invalid payload. An account flags only one of its identities "primary".`, nothing
written. 115 now: unflagging the only primary keeps the 101 A text `Invalid
payload. The identity "<id>" is the account's primary identity: flag another one
primary instead.` (jean first said 115 A, corrected to now).

## Build go 112 A, 113 A, 114 B (jean 2026-12-04 "build => go")
Tests pushed first, red in CI, then the fix. Open choice 116: a downstream
consumer pins a dist build older than 102 B, where an account created with two
identities has none flagged and a password login picks the email identity by a
random `id` tiebreak (equal `date_created`) → ~50% "Invalid user credentials".
116 A: repin to the newest dist build. Correction: 102 B does NOT flag the first
identity sent; a create with several identities and none flagged → 400 `Invalid
payload. An account with several identities flags one of them "primary".` The
consumer's own test payloads had to send `primary: true` on one identity.
Ruled A (jean 2026-12-04 "116 => go"): repinned to dist a0243a2042 (#772 8c46319ec2).

112 A, 113 A, 114 B built, green at c41cfdf541.

Ruling 117 (jean 2026-12-04 "117 => you're right. go now"): now.
`POST /users/me/identities` Joi schema takes only kind/value/password, so
`primary: true` → 400 `Invalid payload. "primary" is not allowed.` before 114 B
runs. 117 A (accept `primary`, answer the 114 B text) rejected: a second way to
do what PATCH `/users/me/identities/<id>` already does. Nothing to build.
Memory-only push 8c46319ec2 went green after one rerun of the known
`assets/concurrency.test.ts` flake.

Rulings 118-122 (jean 2026-12-05 "follow your recos"): 121 A = users
createMany tells the identities service the account is new, skipping the
wasted `readFirstIdentityRows` select (102 B, `user-identities.ts` ~367) on
POST /users/register; a consumer repin follows. The other extra query count
(+1 on a delete whose junction has ON DELETE SET NULL) comes from #766
`4252e6ee6b` purge-by-key reading the rows the rule changes: intended, the
consumer updates its counts (122). 118 A is consumer-side.

121 A built: a users create tells its nested identities they belong to a new
account (`createdParentKeys`, set by processO2M from ItemsService.createMany's
inserted keys only), so 102 B reads no identity for it. Tests `decd57e8a5` red
in CI (unit run 47447086780, bb 47447098007: registration `select` 3 vs 4),
fix `2c4e92de42` (unit green; bb red on 18 more user-create counts, all -1),
counts `23812d65d7` green (Check 47450520900 + 47450531906). A user create
runs one `directus_user_identities` select less (register 4 → 3).

132 A, 133 A, 134 A built (2026-12-07, head `322aa05fe2`, dist `8fc632a7aa`,
`codecov/patch/blackbox` red as before):
- 132 A `046b72de8b`: add + verify identity routes take `verification_url`,
  checked against `USER_IDENTITY_VERIFY_URL_ALLOW_LIST`.
- 133 A `e8652a5264`: `discord` auth provider preset, untried against Discord
  itself (PKCE S256, `access_type=offline`, `prompt=login`).
- 134 A `322aa05fe2`: a link starts from the refresh-token cookie too (session
  unexpired, user active); `readLinkSessionUser` is now async in the SDK type.
- A front reading that cookie needs `AUTH_<P>_MODE=cookie`: the default
  `session` mode sets no refresh cookie.

Migration `20261127A` was edited in place while unreleased: a DB that ran an
earlier dist never re-runs it and fails every session read (`column
i.date_verified does not exist`). Reset that DB; no repair migration (127 A).

143 A (2026-12-07, go given the same day: build and run LOCALLY, no push and no
CI until jean says): `@directus/utils` gains
`getIdentityIdentifier(identity)`: its non-empty email, else `<kind>:<value>`,
else null. `findPrimaryIdentifier` keeps its result and falls back on it:
`findPrimaryEmail(identities) ?? getIdentityIdentifier(findFirstIdentity(...))`,
same output since the fallback runs only when no identity holds an email. Use:
one label per identity row (an sso identity may hold no email). One radical with
the `primary_identifier` field. Rejected: B `getIdentityLabel` (second word for
the same string), C `toIdentityString`.
Built in `0de3f87c7d`, local only at 2026-12-07: not pushed, so in no dist yet.

151 A (2026-12-08, ruling only, no go yet): `POST /users/me/identities/<id>/verify`
awaits the verification mail; a transport failure answers 503 `Service "email" is
unavailable. Could not send the verification mail.` so the front's toast tells the
truth. Today it answers 204 before the mail is tried and only logs `Could not send
address verification mail`. Invite, register and password reset stay fire-and-forget
as upstream (password reset hides whether an account exists). Rejected: B keep the
204 and reword the toast to "Lien demandé".
Built in `94d666c456` (go 2026-12-08, local only, not pushed): the verify route
awaits `mailIdentityVerification`; the add route still fires and logs. Checked on
the review instance against a mailpit catcher: 204 + mail in the inbox with mailpit
up, the 503 above with it stopped.

153 A (2026-12-08, go given): adding an address an identity holds answers 400
RECORD_NOT_UNIQUE with a human message after whose account holds it: "<addr> is
already an address of this account." / "<addr> is already linked to another
account." (`EmailHeldByThisAccountError` / `EmailHeldByAnotherAccountError` in
`user-identities.ts`), `value` the held address without brackets. "this account",
not "your": an admin's createMany runs the same check. Rejected: B one message for
both, C InvalidPayloadError (code turns INVALID_PAYLOAD). An address sent twice in
one payload and the unique-index race keep the generic message.

## Wiring SSO into an app that installs the dist branch (2026-12-08)
Check all of these BEFORE handing over a login to try:
- Depend on `@scalabus/auth-protocol-{oauth2,openid}` + `auth-provider-presets`
  (only the image ships them), else boot fails `"openid", which no protocol is`.
- `AUTH_PROVIDERS="email,<p>"`: `<p>` alone removes the email login (404).
- `PUBLIC_URL` absolute.
- `AUTH_<P>_MODE=cookie` for a front reading the refresh cookie. Missed again here:
  the login came back "The refresh token is required". With a preset it is the
  default only from `4f7617c055` (166 B): a dist copied by hand into the app is
  undone by `pnpm install` until a push rebuilds the `-dist` branch.
- Register 4 redirect URIs in each provider console: `/auth/login/<p>/callback`,
  `/auth/reauthenticate/<p>/callback`, `/users/me/identities/<p>/callback`,
  `/users/register/<p>/callback`.
- Front and Api same-site, else the link start gets 403
  ([[reference_firefox_cookie_partition_localhost_vs_127]], in `~/.agents`).

## Open at 2026-12-08
- **154 = A (jean 2026-12-08, "Go trim per protocol"), built 813726bf08:** the
  openid protocol leaves out of the stored `user_info` the ID token's claims on
  itself (iss, aud, azp, exp, iat, nbf, auth_time, nonce, acr, amr, at_hash, c_hash,
  sid, jti), matched on the root key before `flatten` (so `aud.0`/`amr.1` go too).
  Identifier, email and groups lookups still read every claim; hook
  `providerPayload.userInfo` keeps every claim (upstream contract). oauth2 has no
  standard token claims: nothing stripped. Later, unruled: D, a preset's DROP list
  (`USER_INFO_DROP_KEYS`, never a keep list: 11 C holds, new claims kept; a keep
  list missing `email` blinds `directus_user_identity_conflicts`). Noisy
  Discord/Entra/Keycloak/GitHub field names were from memory: check a real login
  before shipping a list.
- 155-157 (asked 2026-12-08, unruled): jean wants, on the consumer's account page,
  a field to set or change the password, behind a retyped password or an SSO
  re-login, and the same check before adding an identity. Code today: no re-auth
  anywhere; `PATCH /users/me` sets `password` from the session alone; only
  `/me/tfa/generate` takes `password` (verifyPassword tries the password, then each
  SSO identity's `verify`, which only LDAP implements). Recommended: 155 A any
  credential that logs the account in (primary-only or oldest-verified locks out an
  account whose primary is an email row and has no password); 156 A a
  `directus_sessions` column, when the session last proved its user, valid 5 min,
  set by `POST /users/me/reauthenticate` (password) or an SSO start/callback
  (prompt=login, max_age=0, auth_time checked; Google honouring it is untested);
  403 `REAUTHENTICATION_REQUIRED` otherwise; 157 A guard password set, identity
  add, link start, identity remove, primary change, tfa generate. Names not
  proposed yet.
- **155 = A, 156 = A (jean 2026-12-08, no build go):** jean added "(the first
  identity considered verified)" to 155 A, read as the dialog's order (155.1,
  asked). 157: "A but check deeply the cases". Checked in code: every users update
  (PATCH /users/me, /users/<pk>, /users, graphql) funnels through
  `UsersService.updateGroups`, so the password guard sits there; nested
  identities create is already refused for non-admins (88 A'), nested delete is
  not; the link start reads the browser's session row (`readLinkSessionUser`);
  `primary` only feeds primary_email/primary_identifier (no login), so 157 checked
  drops it; `/me/tfa/disable` asks an OTP; `tfa_secret` writes are refused
  (users.ts:472). Raised: 158, a static token on its own account (A refused,
  recommended). Build notes: the session column must survive the refresh
  rotation (next_token); the password re-auth route goes under the login limiter;
  17.2 A's typed address stays (misclick) beside the proof (theft).
- **155.1 = A, 157 = A checked, 158 = A (jean 2026-12-08, no build go):** the
  dialog lists the oldest verified identity first, every credential still passes;
  the five writes of 157 checked (password set, identity add, link, remove, tfa
  generate) through every path, primary change exempt; a static token on its own
  account is refused. Asked next: 159 names (A: `/auth/reauthenticate`,
  `directus_sessions.last_reauthentication`, `REAUTHENTICATION_TTL` 5m,
  `REAUTHENTICATION_REQUIRED`), 160 SSO callback (A: 4th purpose, own redirect
  URI to register in each provider console).
- **159 = A, 160 = A (jean 2026-12-08, "to do on the fork side"; no build go
  yet):** `POST /auth/reauthenticate`, `GET /auth/reauthenticate/<provider>` +
  `/callback` (4th FLOW_PURPOSE `reauthenticate`, cookie
  `<protocol>.<provider>.reauthenticate`), `directus_sessions.last_reauthentication`,
  `REAUTHENTICATION_TTL` default 5m, 403 `REAUTHENTICATION_REQUIRED`. Each provider
  console must register the new redirect URI (jean's action).
- **155-160 built (jean "go" 2026-12-08), commit e3f5861020, local only:** guard
  `refuseStaleReauthentication` (auth/utils/reauthentication.ts) on the own
  account only; cookie mode gets the session from the refresh cookie in the
  authenticate middleware; refresh rotation copies `last_reauthentication`.
  Consequences to keep in mind: a JSON-mode client carries no session, so every
  guarded write is refused there (a consumer's e2e mode included); the Directus
  admin app gets 403 on its own password/identity writes until it proves; an
  `identities: []` users payload counts as a credential write. Consumer front
  pattern: catch the 403, show the proof dialog, retry the write once; the link
  start, a navigation, asks the proof first and chains a provider proof to it.
- **162 = A (jean 2026-12-08, "let's try your reco"), built consumer-side:** SSO
  proof, login, register and link open in a popup, full-page redirect when blocked;
  no fork change (the popup's return page only joins the redirect allow list).
  Rejected: iframe, Google's GIS popup
  ([[reference_google_signin_popup_not_iframe]], in `~/.agents`). Popups not yet
  tried in a browser. Open at handoff: the link popup must open only after the
  proof dialog finished closing.
- **After an SSO proof (jean 2026-12-08), built consumer-side:** the proof dialog
  stays open, says the identity is confirmed and for how many minutes, with only
  "Continue"; the guarded write or the link popup starts from that click. Replaces
  the popup that chained to the link by itself.
- **163 (how a front learns the proof's duration), closed with no fork change:**
  neither A (`GET /auth/reauthenticate` giving the expiry) nor B (TTL in
  `/server/info`): the front's build reads the Api's own `REAUTHENTICATION_TTL` env
  var (jean: "Why not passing a vite env var?"). Don't propose the route again.
- **161, offered, never written:** how a JSON-mode e2e suite gets past the proof.
- **164 A (jean 2026-12-09), built consumer-side:** a confirmed proof left open
  past its TTL sends the dialog back to the proof step with an "expired" banner,
  15 s before the Api's expiry, by timer AND on the Continue click (a sleeping
  laptop delays timers). Rejected B: check only on click. A write refused again
  after a proof re-asks with the same banner. Open: the link start answers a bare
  403 JSON inside the popup, so the opener never learns of an expiry there.
- **165 A (jean 2026-12-09), consumer-side:** the primary identity button is a
  star (filled on the primary row, outlined on hover elsewhere), not a radio.
  Its tooltip says emails go to that identity's address.
- **166 B (jean 2026-12-09):** the google and discord presets set `MODE: 'cookie'`,
  since a preset exists to lighten consumer config and a front reads the
  refresh-token cookie. Cost accepted: the Data Studio's SSO links (whole-page
  redirect, `mode: 'session'`) need `AUTH_<P>_MODE="session"` set back. Rejected
  A: keep the Api default `session`, each consumer sets `cookie`.
  Next new choice: 167.
- 167, offered 2026-12-09, unwritten, unanswered: Apple and Microsoft presets.
  Unchecked: Apple posts its callback and wants a signed client secret; Microsoft's
  `common` endpoint answers a per-tenant issuer openid-client may refuse.
- Asked 2026-12-09, unanswered: what a primary identity with no address does (should
  its star be greyed?). The same day jean was asked to guard the primary change
  with a proof, in error: "157 = A checked" exempts it. Don't re-raise that one.
- Unverified, flagged to jean, no answer: a users read permission lacking `email` on
  identities made `readMe` drop EVERY relational field silently, no 403. May be a
  #772 bug.
- 168, 2026-12-09: jean "mostly agrees" with A (a `directus_user_emails` address row
  holding primary/verified/unique(lower(address)); identities = proofs pointing at
  it, `email` FK nullable; the `email` kind goes). Not formally ruled, no build go.
  168.1: an identity with no address lists under "Sans adresse" (jean agreed).
  168.2 (instance-wide `AUTH_REQUIRE_EMAIL`, names are placeholders): 1 = A (a
  sign-up bringing no address refused 403, no account opens), 3 = A (deleting the
  last address refused). 2 ruled by jean: Discord `email: null` is REFUSED (login,
  link, sign-up); an unverified Discord address is KEPT, as an address with
  `verified: false` (Discord doesn't vouch, Directus' own mail verifies it, 20 A).
  This overturns 93 B' (`toVouchedEmail` dropping the unproven address) and makes
  2 A moot. 169 = A (jean 2026-12-09): the discord preset sets REQUIRE_EMAIL
  (placeholder name), rejected B instance env; github's preset doesn't. Open,
  asked: unverified-address squatting (9 A unique on unverified rows lets a
  Discord account claiming victim@ block the owner). No build go. Next new
  choice: 170.
- **Why `verified` exists (jean 2026-12-09):** an address is verified so the app
  can SEND it mail. A mailbox provider (Microsoft, Yahoo) proves its own addresses
  by the login itself, no email_verified needed; a non-mailbox provider (Discord)
  must send email_verified. 170 offered: the microsoft/yahoo presets list the
  domains they host (VOUCHED_EMAIL_DOMAINS, placeholder) A recommended, since a
  Microsoft account can sit on a gmail.com address / B trust every address.
  Next new choice: 171.
- **170 → A (jean 2026-12-09, "1 => A"):** the microsoft/yahoo presets list the
  domains their provider hosts; an address there lands verified, any other one
  lands unverified and Directus mail verifies it. Research the same day: Microsoft
  has ~180 consumer domains (hotmail|outlook|live|msn|windowslive + country TLDs,
  webtv.net, passport.com legacy), so a pattern `live.*` over-matches; an exact
  list is safer. Microsoft documents `xms_edov` as true for an MSA email, but the
  claims table does not mark it for personal accounts: untested. Yahoo signs up
  on a foreign address too ("My Email"), its domains include aol.com, cox.net,
  verizon.net; Yahoo US email_verified unconfirmed. Next new choice: 171.
- **Mandatory = an address that receives mail (jean 2026-12-09):** personal
  accounts are not required; any provider account type (Microsoft work/school
  included) is fine. Vouched (provider hosts the mailbox, tenant-verified domain
  via xms_edov, or provider email_verified) → verified true; otherwise verified
  false + Directus link; no address → refused. Microsoft then needs ISSUER_URL
  `common` + per-tenant `iss` check (`{tenantid}` template); whether xms_edov
  covers personal accounts (making the domain list moot) is untested.
- **171 → A:** an account whose only address is unverified signs in at once;
  only mail-sending features wait for the link. B (403 EMAIL_UNVERIFIED until
  clicked) rejected: a mistyped address would lock the user out. Next: 172
  (refuse domains with no/null MX, typo hints).
- **173.1 → A with reserves (jean 2026-12-09):** a vouched proof (SSO
  email_verified, or a link click) of an address another account holds
  UNVERIFIED does not open an account at once. The Api answers 409
  (placeholder `ADDRESS_ON_OTHER_ACCOUNT`, the account's providers, a signed
  single-use `pending` proof ~5 min). Either eve logs in to that account with
  one of its credentials → the proving identity joins it, the address turns
  verified; or she can't → a CONFIRM dialog explains and proposes a new
  account, with a link to mail the instance's contact address if she wants
  neither; on confirm the address leaves the old account (owner notified) and
  her account opens through the normal onboarding. Any other credential counts
  for the login (not only a "verified identity": verified lives on addresses).
  Why: pre-account takeover (a squatter keeps his Discord login on an account
  the victim would join); jean's earlier idea (log in + verify on any match)
  rejected for that reason. Security events (claim, move) must be logged for
  admins handling disputes: 174 offered (A: named actions in
  directus_activity + revision, B: own table). Unruled: 173.2 (verified
  address auto-links), 173.3 (no reset mail to an unverified address on an
  account with another credential), the old account left with no address
  (168.2.3). Next new choice: 175.
- **174 (jean 2026-12-09): leans A** (named actions `address_claim` /
  `address_move` in directus_activity + revision), B (own table) if A's
  retention isn't safe. Checked: `schedules/retention.ts` deletes activity by
  `action` (`run` already has FLOW_LOGS_RETENTION), only when
  RETENTION_ENABLED; revisions are deleted by REVISIONS_RETENTION through the
  activity join AND cascade from activity (FK on delete CASCADE);
  activity.user has no FK (a deleted user leaves its id); REST on
  /activity and /revisions is read-only. 174.1 offered: A a retention of their
  own (`SECURITY_ACTIVITY_RETENTION`, placeholder, unset = kept), excluded
  from both the activity and the revisions tasks; B own table. Next new
  choice: 175.
- **174 → B, 174.1 moot (jean 2026-12-09):** security events go to a table of
  their own, `directus_auth_events` (jean's name, domain = authentication,
  as `/auth/*` and `AUTH_*`), never read by the retention job. Rejected A
  (named actions in directus_activity) for the retention risk. Rows so far:
  `address_claim`, `address_move`. No build go. Next new choice: 175.
- **Open at 2026-12-09 end (all unruled, no build go):** 175 (an account
  whose only address moved away by 173.1 A: A the move may empty it, the front
  asks an address at next login; B frozen until an admin acts), 173.2
  (verified address auto-links; C = ask the 173.1 login first, vs a recycled
  domain), 173.3 (A no reset mail to an unverified address when the account
  has another credential), 172.1/172.2 (refuse no/null-MX domain and a typo
  list; DNS timeout refuses with the reason). jean's last challenge: "Didn't we
  state that Discord SSO should work only for verified emails? If so, Mal and
  Eve are the same person. If not, we should IMO." It collides with 168.2
  point 2 (an unverified Discord address is KEPT as verified:false), which is
  the root of the squat (173) and of 175: if Discord logins required
  `verified: true`, mal could not claim eve's address, and 173.1/175 would
  shrink to a password sign-up case. Answer it first, then re-read 168.2.2,
  173.1, 175. Answered: jean's recollection was wrong, 168.2.2 and 170 A
  keep unverified. **176 offered, unruled** (176.1 A refuse a Discord address
  with verified:false, 403; 176.2 A same for any provider's unvouched address,
  B Discord only). 176 A would override 168.2.2 and 170 A; squat stays possible
  via a typed address (password sign-up with verify-email off, account-page
  add), so 173.1/175 remain unless the unique index covers verified rows only
  (possible choice 177). Next new choice: 177.
- **176 → A, both rules (jean 2026-12-09, "way simpler, makes sense for the
  end user"):** 176.1 A: a Discord login or sign-up whose `verified` is false
  is refused, 403 FORBIDDEN "Discord hasn't verified <address>. Verify it in
  Discord, then sign in again."; 176.2 A: same for every provider, any
  address the provider doesn't vouch for (Microsoft/Yahoo outside their
  domain list, 170) is refused, 403 "<Provider> doesn't vouch for
  <address>. Sign in with Google, or with a password.". OVERRIDES 168.2.2
  (unverified Discord address kept) and 170 A (unvouched address kept
  unverified + Directus link). No SSO ever writes an unverified address; only
  a typed one can still be unverified (password sign-up with verify-email off,
  account-page add), so 173.1 A and 175 stay for those paths only. 177
  (unique index on verified rows only) not offered yet. No build go. Next new
  choice: 177.
- **177 → A (jean 2026-12-10):** 170's domain list generalizes to every
  provider: `AUTH_<P>_VOUCHED_EMAIL_DOMAINS` (placeholder) lists the domains
  the admin trusts that IdP for; an address there lands verified even without
  email_verified (an organization's own Keycloak/Shibboleth OIDC), any other
  unvouched address is refused per 176.2 A. Rejected B: one
  `AUTH_<P>_TRUST_EMAIL` flag trusting every address (a student's gmail set in
  the university profile would land verified, unproven). Org coverage under
  176.2 A: Google Workspace via email_verified, Entra work/school via
  xms_edov (untested; optional claim to request; Microsoft may strip
  unverified-domain emails for multi-tenant apps, from memory). No build go.
  178 = unique index on verified rows only, not offered yet. Next new
  choice: 179.
- **179.1 → A (jean 2026-12-10):** an address added on the account page
  writes NO row until its link is clicked: the add (placeholder POST
  `/users/me/emails`) answers 204 and mails a link carrying the address
  signed; the click (placeholder `/users/me/emails/verify`) writes the row
  verified. Sign-up keeps 171 A (in at once on an unverified address, jean:
  faster activation, AARRR). Rejected B: no add until the sign-up address is
  verified (a sign-up typo like lea@gmail.fr could never be fixed). With 176 A,
  the only unverified rows left come from a password sign-up while
  public_registration_verify_email is off. Consequences, not ruled: 178 drops
  out (9 A suffices, no pending row to collide with); the click runs 173.1 A
  when another account holds the address unverified, 173.2 when verified;
  173.3, 175, 172 stay for the sign-up path only. Offered as 180, not written:
  the click re-checks the current rows (address removed, or moved to another
  account since the mail), never trusting the link alone. No build go. Next
  new choice: 180.
- **178 → A = keep 9 A (jean 2026-12-10):** unique(lower(address)) on every
  directus_user_emails row, verified or not. jean: two accounts able to log
  in with the same address is a dead end. A password sign-up on an address
  another account holds unverified gets the 400 RECORD_NOT_UNIQUE; eve takes
  it back by a proof (Google login, or an add from the account page per
  179.1 A), which runs 173.1 A. Rejected B: unique on verified rows only.
  Still unwritten: 180 (the link click re-checks the current rows), and a
  possible anti-enumeration choice (204 + a mail instead of the 400). Next
  new choice: 180.
- **173.2.1 → A (jean 2026-12-10), overturns Linking B for this case:** a
  vouched SSO login (176 A: provider claim proven, never configurable) whose
  address another account holds VERIFIED links the new identity to that
  account and logs in, no 409/login step. jean: providers work only with
  verified emails, so both sides proved the mailbox. A recycled address gets
  no more than a reset already gives. The link writes `identity_link` to
  directus_auth_events and mails the account's other verified addresses.
  An address held UNVERIFIED still goes through 173.1 A. Rejected B: 409 and
  one login first. 173.2.2 (does 177's admin domain list count as vouching
  for this link? nOAuth risk) rewritten with full premises, unruled.
- **177.2 → A (jean 2026-12-10), overturns 177 A:** no admin domain list
  (`AUTH_<P>_VOUCHED_EMAIL_DOMAINS` dropped). An SSO address is the
  provider's own proof or nothing; a Keycloak with "Verify email" off and an
  editable email gets 176.2's 403, the admin's fix being Keycloak-side
  ("Verify email" on, or LDAP "Trust Email" + read-only email). Moots 173.2.2
  and the 177 hole (a user claiming another's address first). jean's text
  for the refusal: "univ doesn't vouch for ana@univ.edu. Sign in with an
  external provider that verified your email, please." Open as 177.2.1: the
  browser flow only carries `?reason=<code>` (sso-auth-router.ts), so the
  login page never shows the message under FORBIDDEN: own code (placeholder
  ADDRESS_NOT_VOUCHED) recommended; 177.2.2: name the instance's other
  providers + password in the text, recommended. Next new choice: 180.
- **177.2.1 → A, 177.2.2 → A (jean 2026-12-10):** the unvouched-address
  refusal gets its own error code (placeholder ADDRESS_NOT_VOUCHED, 403), so
  the browser flow's `?reason=` names it and the login page shows its own
  text, not FORBIDDEN's generic one. The text names the ways in, built from
  the config: "univ doesn't vouch for ana@univ.edu. Sign in with an external
  provider that verified your email (Google, Discord) or with a password,
  please." The list = AUTH_PROVIDERS minus the refusing one; "or with a
  password" only when public_registration is on; no other way in → jean's
  text alone, without the parenthesis. Next new choice: 180.
- **181 (jean 2026-12-10): one rule for sign-up, login and link: an
  unvouched address counts as no address, AUTH_<P>_REQUIRE_EMAIL
  (placeholder) decides.** 181.1 A (= the 176.1 A reading): flag on → a
  login of a known identity whose provider now sends an unvouched address is
  refused 403 ADDRESS_NOT_VOUCHED, like a sign-up; rejected B (logged in,
  address skipped) — jean: one strict rule, Discord verified false is rare.
  181.2 A: flag off → in like an account with no address (identity email
  null), the unvouched address never written to directus_user_emails, on
  sign-up and login alike; rejected B (403 while no email at all gets in).
  Open, flagged: with "Mandatory = an address that receives mail" and 182 A
  every preset could set REQUIRE_EMAIL, so does the flag stay at all? 182
  (GitHub /user/emails, 9 B back, A recommended) unruled. 180 stays the
  link-click re-check. Next new choice: 183.
- **182 → A (jean 2026-12-10): GitHub proves its addresses through
  /user/emails (9 B back, 9 C dropped).** The github preset sets
  `AUTH_GITHUB_EMAILS_URL` (placeholder, a new generic oauth2 option) to
  https://api.github.com/user/emails and `AUTH_GITHUB_SCOPE` to
  `read:user user:email`; Directus takes the address flagged primary and
  verified, never the users.noreply.github.com one (receives no mail). The
  consent screen asks ana to share their addresses; declined → no proof, so
  181 applies (REQUIRE_EMAIL on → 403 ADDRESS_NOT_VOUCHED, off → in with no
  address). The preset can now set REQUIRE_EMAIL like discord's. Unverified:
  the /user/emails fields, the noreply row, Directus's default oauth2 scope
  and whether GitHub refuses an unknown `email` scope: check on a real
  GitHub login before building. Rejected B (keep 9 C: GitHub accounts have
  no address). Still open: does REQUIRE_EMAIL stay at all. Next new choice:
  183.
- **183 (jean 2026-12-11): one flag, the existing
  `AUTH_<P>_REQUIRE_VERIFIED_EMAIL`, kept and true by default (it already
  is in code); the placeholder `AUTH_<P>_REQUIRE_EMAIL` is dropped.** True or
  unset → a sign-up, login or link bringing no address or an unvouched one is
  refused 403 (181.1 A). False → 181.2 A: in with no address, the unvouched
  one never written. The presets set nothing; github's needed `false` goes
  with 182 A. Rejected: no flag at all (183 A), a second flag off by default
  (183 B). To change at build: today the flag on lets `email: null` in, and
  off stores the unproven address on the identity (`toVouchedEmail`). Kept:
  the boot refusal of a provider that can't tell a verified email. An
  existing SSO account with no address gets the 403 after the upgrade until
  its provider proves one, or the admin sets false. Offered, unruled: the
  `email: null` text "Discord sent no email address. Add one in Discord and
  verify it, then sign in again." No build go. Next new choice: 184.
- **173.3 → A, through 173.1's flow (jean 2026-12-11):** a password reset asked
  on an address held UNVERIFIED by an account that has another credential never
  resets that account at once. `/auth/password/request` still answers 204, with
  no hint. The MAIL itself (jean's point: whoever reads it owns the mailbox)
  names the other provider and offers both ways: log in with it (the account is
  theirs: the address turns verified, then the reset goes through), or open a
  new account with the address, which leaves the old account (owner notified);
  no second validation mail. Neutral wording, never "you are being hacked": a
  typo or a lost Discord account looks the same. Events `address_claim` and
  `address_move` in `directus_auth_events`. The links re-check the rows when
  used, the 409 `ADDRESS_ON_OTHER_ACCOUNT` + `pending` staying for a
  credential added after the mail. Accepted limit: an owner who lost the other
  credential gets a new account, only an admin recovers the old one. A
  password-only account resets as before (point 1 A). Rejected B: 204 and no
  mail, the owner is stuck. No build go. Still open: 175, 180, 184, 172.1,
  172.2, the `email: null` text. Next new choice: 185.
- **185 → A (jean 2026-12-11, jean's idea):** a mailed verify link (sign-up and
  account-page add) proves the mailbox only, so it also needs the ACCOUNT: a
  session of that same account already open in the browser is enough, else the
  page asks for its password (or a login with one of its providers). A session
  of another account doesn't count. Today both links
  (`GET /users/register/verify-email`, `GET /users/identities/verify-email`)
  verify on the token alone: a typo'd address's real owner who clicks verifies
  the stranger's account, then 173.2.1 A joins their Google to it, even with
  `public_registration_verify_email` on. Password reset is out of scope (the
  password is forgotten by design). To build with care: a strict SameSite
  session cookie is withheld on the click from a mail, so the opened page
  does the verifying request itself. Rejected B: the click alone verifies.
  Doesn't settle 175 (the SSO path uses no verify link), still open. No build
  go. Next new choice: 186.
- **175 → A (jean 2026-12-11):** when 173.1 A's "not my account" takes the old
  account's only address, the address moves and the account keeps none
  (168.2.3 still refuses a user deleting their own last one).
  - Old owner still logged in: the profile page opens and can't be closed, nor
    its error message, until a new address is added.
  - Old owner logged out: can't log in again; signs up anew and files a
    dispute with the admins, who give the old account its address back.
  - So a sign-up event is needed in `directus_auth_events` too (which account
    registered with which address, when), next to `address_claim` /
    `address_move`. Read from jean's "subscription event"; name not ruled.
  - jean's details: "added" = a VERIFIED address; NO log out from that page;
    an account with any other identity is not blocked.
  - Rejected B: refused until an admin acts.
- **186 (jean 2026-12-11):** the dispute gives the old account an UNUSED
  address, never the one taken back, and no address moves between accounts.
  Both OK'd by jean 2026-12-11: an address the owner used
  to sign up anew is freed by deleting that new account first; the admin's add
  mails the 179.1 link, and 185 A asks the old account's password there, which
  proves the owner without the admin judging. No build go. Next new choice:
  187.
- **183's `email: null` text → OK (jean 2026-12-11):** "Discord sent no email
  address. Add one in Discord and verify it, then sign in again." ("Discord" =
  the provider's LABEL), 403, for a provider account with no address (a
  phone-only Discord sign-up) while `AUTH_<P>_REQUIRE_VERIFIED_EMAIL` is on.
  Told to jean with it, only the text was answered: a code of its own
  (`ADDRESS_NOT_SENT`, placeholder), as the SSO redirect carries only
  `?reason=<CODE>`; a server warning naming the provider and its scope, as a
  scope without `email` gives every user this text. No build go.
- **172.1 → A, 172.3 → A (jean 2026-12-11):** `POST /users/register/email`
  refuses, 400 INVALID_PAYLOAD, a domain that can't receive mail (doesn't
  exist, null MX, or no MX); told to jean: a domain receiving on its A record
  alone is refused too. A DNS server that doesn't answer refuses with 503
  SERVICE_UNAVAILABLE and the reason, never lets in silently. Off switch
  `AUTH_EMAIL_CHECK_DOMAIN` (placeholder, true by default). Already there:
  Joi's `email()` refuses an unknown ending (`gmail.con`), and
  `public_registration_email_filter` lets an admin block a domain by hand. The
  app's register form shows INVALID_PAYLOAD as "Wrong username or password":
  it must show the reason. 172.2 A (typo list, gamil.com) found weak by jean,
  who offers a "retype email" field instead: open. No build go.
- **172.2 → A (jean 2026-12-11, jean's idea):** no typo list; the password
  sign-up form gets a "retype email" field. Pasting is disabled in that field
  (not in the first one), and the form can't be submitted while the two
  differ, "The two email addresses don't match." being shown. Form only: the
  API keeps one `email`, another front end adds its own field. Not on the
  account page's add form (179.1 A writes nothing before the click). With no
  list, 172.1's message has no suggestion: `"gmail.fr" receives no mail.`
  Accepted leftover: a typo made twice on a live domain. 172 is closed. No
  build go.
- **180.1 → A (jean 2026-12-11):** the account-page link clicked after another
  account got the address verified is refused, 409 `ADDRESS_ON_OTHER_ACCOUNT`
  (placeholder), naming the way in: "Another account uses "ana@new.io". Log in
  to it with Google." Nothing moves between accounts (as 186). Defaults told to
  jean, no objection: clicking twice answers a success both times; a sign-up
  link verifies only an address still on the account that signed up.
- **180.2 jean leans B (2026-12-11):** the old link of an address removed since
  is refused, jean's text "You are trying to verify an email you already
  deleted". Offered back as A: an `address_remove` row (placeholder) in
  directus_auth_events, the click refused when it is later than the mail's
  `iat`, so no used link is stored. Awaiting the go on the mechanism and text.
- **180.2 → A (jean 2026-12-11, jean's idea):** removing an address writes
  `address_remove` (placeholder) to directus_auth_events; a link whose mail was
  sent before that removal is refused, 400 INVALID_PAYLOAD: ""ana@new.io" was
  removed from your account after this mail was sent. Add it again to get a new
  link." No used link is stored. Told to jean: these rows keep the removed
  address, so an erasure request must cover them. 180 is closed. No build go.
- **Open after 180 (2026-12-11):** 184 (sign-up on a held address: 204 + a mail
  instead of the 400, anti-enumeration), announced as next, not written yet.
  Offered twice, never answered: the "it's not my account" link in a
  password-only account's reset mail too (without it, the address's real owner
  who resets lands in the stranger's account).
- **184.1 → A, 184.2 → A (jean 2026-12-11):** a password sign-up on an address
  a verified account holds. `public_registration_verify_email` on: 204 as for
  a free address, plus a mail to the holder naming how to get in, limited per
  address; the 400 of `132a9324fe` goes (points 9 A and 1 D, this case only).
  Off: the 400 RECORD_NOT_UNIQUE stays. jean's points: a free address is in at
  once (171 A) and a taken one can't be, so a 204 hides nothing there; the
  registration limiter (5 per 60 s per IP, REST and GraphQL) slows a scan.
  Told to jean: one known address stays testable; `RATE_LIMITER_STORE=memory`
  counts per process, so the real limit is 5 x workers; `IP_TRUST_PROXY=true`
  believes the first X-Forwarded-For entry, so the proxy in front must
  overwrite that header. 184 is closed. No build go. Next new choice: 187.
- **187 → A (jean 2026-12-11):** the reset mail of an account with only a
  password (no row in `directus_user_identities`) and an unverified address: a
  stranger signed up with eve's address, so eve's reset lands in their account.
  173.3 A covers accounts with another login only.
  A: the mail also offers "not my account" → new empty account via
  `/users/register/pending`, the address moves to it, logged as `address_move`;
  the old account keeps no address, so only an admin can recover it, and the
  page behind the link should say so before confirming. Verified address: reset only.
  jean's condition: the event must be logged, so that eve, having clicked "not
  my account" on an account that was theirs, can file a bug and get their data
  back. The `address_move` row does it: `from_user` is the old account, which
  is never deleted by the move. Recovery follows 186: an admin gives the old
  account another, unused address; eve@proton.me stays on the new one.
  Rejected B: only the reset, as now. No build go. Next new choice: 188.
- **Build go (jean 2026-12-11, "go build"):** everything ruled 168 → 187, the
  "No build go" notes above are lifted. Local only: commits, no push, no CI,
  review instance left running. The local review database already applied the old
  `20261127A` migration, so the rewritten one does not rerun there by itself.
- **Built 2026-12-11, local commits `868216f54a` → `22a57dc39a`, not pushed.**
  168 → 187 are in the code, the code is the reference for names. Where:
  `api/src/services/address-proofs.ts` (add, verify, claim, register, move),
  `user-emails.ts`, `api/src/auth/utils/address-errors.ts` (every refusal text),
  tables `directus_user_emails` and `directus_auth_events`.
  Names settled while building, not ruled by jean: the event `address_register`,
  `AUTH_EMAIL_CHECK_DOMAIN`, `AUTH_<P>_EMAILS_URL`, the error codes
  `ADDRESS_NOT_VOUCHED`, `ADDRESS_NOT_SENT`, `ADDRESS_ON_OTHER_ACCOUNT`,
  `ACCOUNT_LOGIN_REQUIRED`, and `$CURRENT_USER.emails.verified_address` (was
  `identities.verified_email`).
  Behaviour to keep in mind: the migration leaves every address unverified, SSO
  ones included, until the next vouched login. A provider with
  `AUTH_<P>_REQUIRE_VERIFIED_EMAIL=false` never writes an address.
  Not proven yet: no blackbox feature has run, their statement counts wait for
  the first CI run (`tests/blackbox/copy-statement-counts.mjs <ci-log>`), and
  182 was never tried against a real GitHub login. Not built: 167 (Apple and
  Microsoft presets) and Yahoo.

## Autoreview #772 rulings 188-190 (jean 2026-12-12 "1, 2, 3 => follow your reco")
Built 2026-12-12, local commits, not pushed.
- **188 A** `d50816c417`: the Data Studio's `api` interceptor catches 403
  `REAUTHENTICATION_REQUIRED`, opens `reauthentication-dialog.vue` (password →
  `POST /auth/reauthenticate`; an SSO provider the account has an identity of →
  popup on `/auth/reauthenticate/<p>?redirect=/admin/reauthenticated`, the
  `reauthenticated-popup` route posts on BroadcastChannel
  `directus-reauthentication`), then sends the write again ONCE
  (`reauthenticated: true` on the config). One dialog for every write refused
  meanwhile; cancel keeps the write refused. en-US text now "Confirm it is you
  again first". A login stays NOT a proof (B refused).
- **189 A** `5373f6f565`: `refuseStaleReauthentication` also in
  `UserEmailsService.createMany` / `validateKeysToDelete` and
  `UserIdentitiesService.createMany` (admin branch) / `validateKeysToDelete`,
  so `/items`, nested writes and extensions need the proof too. A null
  accountability (`system*Service`) is never checked.
- **190 A** `f2313e8fd4`: every address in an error text goes through
  `JSON.stringify` (`user-emails.ts` held/linked texts + duplicates value,
  `address-errors.ts` vouch / register offer / on-another-account).
Unproven: no bb run yet (CI only on jean's go); a bb scenario where the
admin's static token adds/removes its OWN address or identity through `/items`
would now get 403 (158 A).

## 191 A (jean 2026-12-14 "go A"): a login is not a proof, 188 stands

A consumer's ask that a login write `last_reauthentication` was refused: no
fork change. Why: a silent SSO login (provider cookie still alive) types
nothing, and a device left open inside the window could add an address and
reset the password with it. A provider-only account proves itself by the
provider proof of 155 A. Rejected B: the login stamps the proof (reverts 188,
flips updates.feature's 403 after a login).

## 192 A (jean 2026-12-14 "192 A"): the move is `take-back-unverified`

`POST /users/me/emails/move` → `/users/me/emails/take-back-unverified`. The name
says the guard: only an address still unverified on the other account can be
taken back; one verified since gets the 409 ADDRESS_ON_OTHER_ACCOUNT. One
radical down to stored data: `moveAddress` → `takeBackUnverifiedAddress`, token
field `moveTo` → `takeBackTo` (it names the destination, not the guard), auth
event `address_move` → `address_take_back`, Planner `movePendingAddress` →
`takeBackUnverifiedAddress`, i18n `front.pending_address.move.*` →
`.take_back.*`. Rejected: `move` (says where the row goes, not which address
may), `take-back` (silent on the guard), `reclaim` (blurs with
`/users/emails/claim` and `address_claim`), `recover` (reads as password
recovery). Rename held until jean's go.

## 193 A (jean 2026-12-14 "go to build it", picked "Verify takes back"): a password-proved link takes back

`POST /users/emails/verify` for an `add` link whose address another account holds
unverified: when a password (not the account's session) proved the account, the
link takes the address back in that same request (204, auth event
`address_take_back`). No 409, no `takeBackTo` pending token: a logged-out take back
never exists, since nobody holds a session to post `take-back-unverified` with.
With the account's own session the 409 + pending token stay (the take back then
asks a fresh proof, 189 A). `verifyAddress` and `takeBackUnverifiedAddress` share
the private `writeTakeBack`. Rejected: one form on the pending page that logs in,
reauthenticates then takes back (password typed once but three requests).
Next new choice: 194.

## 197 A (jean 2026-12-14): a link started on a stale proof goes back to its redirect

`GET /users/me/identities/<provider>?redirect=/admin?tab=me` with a session whose
proof is older than REAUTHENTICATION_TTL → 302
`/admin?reason=REAUTHENTICATION_REQUIRED` (query dropped, as the callback's 38 A
refusals do; the directive's "append with &" was not followed for that reason).
The redirect is checked FIRST: a refused one keeps its 400, no redirect keeps the
403 JSON. Built in `sso-auth-router.ts` (#772 `7e48c30033`); bb step `logIn`
treats a start 302 not aimed at the provider's issuer as the answer. Consumer:
the Planner's link popup reopens the proof dialog with the expired banner (164 A)
on that reason, `AccountIdentities.vue` `linkIdentityAfterProof`.

## 198 A (jean 2026-12-14): a `mode: json` token never proves nor writes its credentials

A json login's access token names no session, so `POST /auth/reauthenticate`
and every own-credential write answer 403 "Confirm it is you again first.", as
a static token (158 A). No API change; pinned by `reauthentication.test.ts`
"refuses a request with no session". No bb file had to switch: every bb proof
already logs in with `mode: session`; the json logins left only check that a
password opens the account. Rejected B: a json token naming its session.

## 199 A (jean 2026-12-14): `/users/me/tfa/disable` spends the login budget

`checkAuthRateLimit` runs before the handler (CodeQL alert 114, #772
`7158c8a013`): with POINTS 2 the third OTP guess gets 429 REQUESTS_EXCEEDED,
retry-after BLOCK_DURATION. bb `users/tfa-disable-rate-limit.feature` on a
spawned instance. Rejected B: dismiss 114 as upstream's.

## 196 A — a link refused for a held address names no providers

The link redirect keeps `?reason=ADDRESS_ON_OTHER_ACCOUNT` alone: no providers
in it (they would tell any linking browser how the other account logs in; the
login page lists every provider anyway). The front, on the account page only,
says: log out, log in to that account, then link the login there.

## 204 A — a refused link's redirect drops its own query

Both refusals (stale proof at the start, 197 A; suspension before the
callback, 38 A) send `<redirect path>?reason=<code>`: the redirect's own query
(`/admin?tab=me`) is dropped, no edit. Every reader takes `reason` by key, so
the message is the same either way. Splitting on `?` also drops a `reason` an
earlier refusal left in the page URL: the app links with
`redirect=window.location.href`, so an `&reason=` append would show the OLD
code (`route.query.reason[0]`). Rejected B (start only appends, one redirect
comes back two ways), C (both append, needs `searchParams.set`).

## 211-219 A — naming review of merge gate point 3 (2026-12-15)

Every recommended name taken:
- 213 A: the signed token of ADDRESS_ON_OTHER_ACCOUNT is a `proof`: extension
  and body field `proof`, type `AddressProof`, `signAddressProof` /
  `readAddressProof`, JWT scope `address-proof`, app hash `#proof=`.
- 211 A: `POST /users/register/proven-address`, sdk
  `registerUserWithProvenAddress`, service `registerProvenAddress`.
- 212 A: `POST /users/emails/verify-proven`, sdk `verifyProvenEmail`, service
  `verifyProvenAddress`; the event `address_claim` keeps "claim" for the proof.
- 214 A: `claimHeldAddress` → `recordClaimAndCreateHeldAddressError`,
  `describeHeldAddress` → `createHeldAddressError`.
- 215 A: sdk `mailMyEmailVerification` / `mailUserEmailVerification`, service
  `mailAddressVerification`; routes `/users/me/emails`, `/users/<id>/emails` kept.
- 216 A: `AddressVerifiedOnOtherAccountError` / `AddressVerifiedOnThisAccountError`,
  code and message unchanged.
- 217 A: ADDRESS_NOT_SENT → ADDRESS_NOT_PROVIDED, `AddressNotProvidedError`.
- 218 A: app `toPrimaryEmail()`, `toProviderLabel()`.
- 219 A (consumer): `keepAddressOnThisAccount`, `sendAddressToken`.
- 226 A: app `register-address.vue` → `register-proven-address.vue`,
  `RegisterProvenAddress`, `.register-proven-address`, `registerProvenAddress()`,
  `registering` → `registeringAddress`; one commit after the 227 agent finishes.
- 227 A: `/users/me/email-providers` lists the hosting provider first, then every
  provider vouching the address it sends (Discord can prove a gmail address); the
  dialog carries the address through the redirect and shows a notice if still
  unverified on return. Planner dialog providers use `<SsoProviderButtons tile>`.
- 228 A / 229 A (Planner): the address to verify rides sessionStorage
  (`storeAddressToVerify`/`retrieveAddressToVerify`), never a `?verify_address=` URL
  param; storage helpers are named store/retrieve.
- 230 A: `GET /auth/reauthenticate` → `{ data: { expires: <ms left> | null } }` from
  the session's `last_reauthentication` + REAUTHENTICATION_TTL (ms left: no clock
  skew); 401 without a user. Planner's account section shows a lock until then, a
  countdown while unlocked, its three credential controls disabled while locked.
- 231 A (Planner, supersedes the "disabled while locked" part of 230 A): the lock +
  countdown are an INDICATOR only. Credential buttons stay enabled while locked; a
  click asks for the proof first (one click, as before 230); unlocked, linking a
  provider opens its popup with no dialog. Jean's "all need a re-auth to be
  enabled" never meant disabling. Local commit f77fbf87, not gated/pushed.
- Proof dialog/profile, 2026-12-16 (Planner): cancelling the confirm dialog is silent
  (`ProofCancelledError` swallowed by Identities, Password, ClaimAddressPage). Countdown
  uses the inbox libs (VueUse `useTimestamp` + luxon `m:ss`, ceil), ruling "1 A".
  Planner unlock TTL is 3m (`REAUTHENTICATION_TTL` in tracked `apps/directus/env/.env`);
  fork default stays 5m. No autofocus on the dialog's password field; "ou via"
  separator between password and SSO tiles (login page gets the same).
