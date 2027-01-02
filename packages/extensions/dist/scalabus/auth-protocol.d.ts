import { Accountability, ApiExtensionContext, SchemaOverview } from "@directus/types";
import { CookieOptions, Request, RequestHandler, Response, Router } from "express";
import { Knex } from "knex";

//#region src/scalabus/auth-protocol.d.ts
interface AuthProtocolOptions {
  knex: Knex;
  schema: SchemaOverview;
}
interface UserIdentity {
  id: string;
  user: string;
  /** The name of the SSO provider that vouches for `value` */
  kind: string;
  value: string;
  date_created: string | Date;
  /** The `directus_user_emails` row its provider proved, null for none */
  email: string | null;
  /** Who verified a `mail-link` an admin wrote; null for the api's flows */
  user_verified: string | null;
  auth_data: string | Record<string, unknown> | null;
  user_info: string | Record<string, unknown> | null;
  scope: string | null;
}
interface User {
  id: string;
  first_name: string | null;
  last_name: string | null;
  password: string | null;
  status: 'active' | 'suspended' | 'invited';
  role: string | null;
  /** The identity the login, or the session, was made with */
  identity: UserIdentity | null;
  app_access: boolean;
  admin_access: boolean;
}
/**
 * What an identity is looked up for: a login finds it, a link adds it to the
 * session's account, a register creates its account
 */
type FlowPurpose = 'login' | 'link' | 'register' | 'reauthenticate';
/**
 * What a flow's start asks the provider: `true` its consent again, `'none'`
 * no screen at all (92 A), `false` what the provider sees fit
 */
type SsoPrompt = boolean | 'none';
interface IdentityLookupOptions {
  purpose: FlowPurpose;
  /**
   * The account a link adds the identity to, or a reauthenticate proves, from
   * the session it started in
   */
  accountUserId: string | null;
  /** Where the request comes from, kept with the auth events it writes */
  ip?: string | null;
}
/** What core's `AuthProtocol` gives the protocols extending it */
interface AuthProtocolInstance {
  knex: Knex;
  schema: SchemaOverview;
  /** The `kind` of the identities this provider logs in with */
  identityKind: string;
  getIdentity(payload: Record<string, any>, options: IdentityLookupOptions): Promise<UserIdentity>;
  /** The account a payload logs in to, a password login proving no identity */
  getLoginAccount(payload: Record<string, any>, options: IdentityLookupOptions): Promise<{
    userId: string;
    identity: UserIdentity | null;
  }>;
  verify(user: User, password?: string): Promise<void>;
  login(user: User, payload: Record<string, any>): Promise<void>;
  refresh(user: User): Promise<void>;
  logout(user: User): Promise<void>;
}
type AuthProtocolClass = new (options: AuthProtocolOptions, config: Record<string, any>) => AuthProtocolInstance;
/** What `createSsoAuthRouter` asks of the provider its flow logs in with */
interface SsoAuthProtocolInstance extends AuthProtocolInstance {
  generateCodeVerifier(): string;
  generateAuthUrl(codeVerifier: string, prompt: SsoPrompt, flowPurpose: FlowPurpose, /** 92 A: the account the provider logs in, by its address */
  loginHint?: string): string | Promise<string>;
}
type SsoProfile = {
  /** The log prefix of the provider, `[openid:<provider>]` */
  logPrefix: string;
  provider: string;
  identifier: string;
  email: string | undefined;
  /**
   * `AUTH_<P>_REQUIRE_VERIFIED_EMAIL`: a login bringing no address its
   * provider verified is refused (181 A)
   */
  requireVerifiedEmail: boolean;
  /** The provider's raw email-verified claim, absent when it sends none */
  emailVerifiedClaim?: unknown;
  userInfo: Record<string, unknown> | null;
  /**
   * 156 A: the ID token's `auth_time`, in seconds, when the provider logged the
   * person in; absent when it sends none (oauth2 has no ID token)
   */
  authTime?: number;
  scope: string | null;
  /** Legacy `auth.update` payload, before its filter */
  updatePayload: Record<string, unknown>;
  /** Legacy `auth.create` payload, before its filter */
  createPayload: Record<string, unknown>;
  hookMeta: Record<string, unknown>;
  /**
   * `AUTH_<P>_ALLOW_PUBLIC_REGISTRATION`: `false` closes registration for this
   * provider, any other value leaves the `public_registration` setting's call
   */
  allowPublicRegistration: unknown;
};
interface GetConfigFromEnvOptions {
  omitPrefix?: string | string[];
  omitKey?: string | string[];
  type?: 'camelcase' | 'underscore';
}
interface AuthRateLimiter {
  points: number;
  consume(limiterKey: string): Promise<unknown>;
  delete(limiterKey: string): Promise<unknown>;
}
/**
 * Point 50 A: every runtime name a protocol extension takes from core. A
 * bundle copy of `@directus/env` would read `process.env` afresh and miss the
 * variables a preset sets, so `getConfigFromEnv` reads core's own env.
 */
interface AuthProtocolKit {
  AuthProtocol: abstract new (options: AuthProtocolOptions, config: Record<string, any>) => AuthProtocolInstance;
  PasswordAuthProtocol: AuthProtocolClass;
  getAuthProvider(providerName: string): AuthProtocolInstance;
  resolveSsoIdentity(context: AuthProtocolOptions, ssoProfile: SsoProfile, options: IdentityLookupOptions): Promise<UserIdentity>;
  updateIdentityAuthData(context: AuthProtocolOptions, identityId: string, authData: string): Promise<void>;
  readProvenLinkUser(req: Request): Promise<string>;
  readPublicRegistrationOrRefuse(context: AuthProtocolOptions, providerFlag: unknown): Promise<unknown>;
  FLOW_PURPOSES: FlowPurpose[];
  toCallbackUrl(providerName: string, flowPurpose: FlowPurpose): string;
  toFlowCookieName(protocolName: string, providerName: string, flowPurpose: FlowPurpose): string;
  /** Point 53 A: the one login, link and register router of oauth2 and openid */
  createSsoAuthRouter(providerName: string, protocolName: string, flowPurpose: FlowPurpose): Router;
  isLoginRedirectAllowed(redirect: unknown, providerName: string): boolean;
  respond: RequestHandler;
  /**
   * #782, #807: the per-IP RATE_LIMITER_AUTH budget of every sso start and
   * return and every login that posts a password
   */
  checkAuthRateLimit: RequestHandler;
  /**
   * Ruling 66 A: the same budget on a route the provider sends the browser
   * back to, which past it redirects to the login page instead of a 429
   */
  checkCallbackRateLimit: RequestHandler;
  /**
   * Point 64 A: spends 1 point of the per-IP RATE_LIMITER_REGISTRATION
   * budget. Ruling 68 A: past it, redirects to the login page with its
   * Retry-After, and resolves true: the caller answers nothing more.
   */
  spendRegistrationBudgetOrRedirect(req: Request, res: Response): Promise<boolean>;
  asyncHandler(handler: RequestHandler): RequestHandler;
  getIPFromReq(req: Request): string | null;
  REFRESH_COOKIE_OPTIONS: CookieOptions;
  SESSION_COOKIE_OPTIONS: CookieOptions;
  getSecret(): string;
  verifyJWT(token: string, secret: string): Record<string, unknown>;
  getConfigFromEnv(prefix: string, options?: GetConfigFromEnvOptions): Record<string, any>;
  createDefaultAccountability(overrides?: Partial<Accountability>): Accountability;
  createRateLimiter(configPrefix: string, configOverrides: Record<string, unknown>): AuthRateLimiter;
  RateLimiterRes: abstract new (...args: never[]) => {
    msBeforeNext: number;
  };
  stall(stallTime: number, timeStart: number): Promise<void>;
}
type AuthProtocolContext = ApiExtensionContext & {
  auth: AuthProtocolKit;
};
/**
 * What an `auth-protocol` entry gives core: the class `AUTH_<P>_PROTOCOL`
 * builds, and the router of a provider and flow purpose. A protocol with no
 * link or register flow gives none for them.
 */
interface AuthProtocolConfig {
  protocolClass: AuthProtocolClass;
  createRouter(providerName: string, flowPurpose: FlowPurpose): Router | undefined;
}
type AuthProtocolFactory = (context: AuthProtocolContext) => AuthProtocolConfig;
//#endregion
export { AuthProtocolClass, AuthProtocolConfig, AuthProtocolContext, AuthProtocolFactory, AuthProtocolInstance, AuthProtocolKit, AuthProtocolOptions, AuthRateLimiter, FlowPurpose, GetConfigFromEnvOptions, IdentityLookupOptions, SsoAuthProtocolInstance, SsoProfile, SsoPrompt, User, UserIdentity };