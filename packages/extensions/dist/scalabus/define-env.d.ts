import { EndpointEntry, HookEntry, MigrationConfig, MigrationEntry, OperationApiEntry } from "./define-entry.js";
import { EndpointExtensionContext, HookExtensionContext, OperationContext, RegisterFunctions } from "@directus/types";
import { Router } from "express";
import { DeclaredEnvVarValue, Env, EnvVarDeclarations } from "@directus/env";

//#region src/scalabus/define-env.d.ts
/** The variables an extension declares, every one named under `prefix`. */
interface ExtensionEnvVars<ExactDeclarations extends EnvVarDeclarations = EnvVarDeclarations> {
  prefix: string;
  vars: ExactDeclarations;
}
/**
 * The variables an extension declares, typed: always set, since the boot
 * refuses one without a default left unset (core's may be `undefined`).
 */
type ExtensionDeclaredEnvVars<ExactDeclarations extends EnvVarDeclarations> = { -readonly [VarName in keyof ExactDeclarations]: DeclaredEnvVarValue<ExactDeclarations[VarName]> };
/** `Context` with `env` typed: core's variables and the extension's. */
type WithDeclaredEnvVars<Context, ExactDeclarations extends EnvVarDeclarations> = Omit<Context, 'env'> & {
  env: Env & ExtensionDeclaredEnvVars<ExactDeclarations>;
};
type EnvEndpointHandler<ExactDeclarations extends EnvVarDeclarations> = (router: Router, context: WithDeclaredEnvVars<EndpointExtensionContext, ExactDeclarations>) => void;
type EnvOperationApiConfig<Options, ExactDeclarations extends EnvVarDeclarations> = {
  id: string;
  handler: (options: Options, context: WithDeclaredEnvVars<OperationContext, ExactDeclarations>) => unknown;
};
interface ExtensionEnvVarsHelpers<ExactDeclarations extends EnvVarDeclarations> extends ExtensionEnvVars<ExactDeclarations> {
  defineHook: (name: string, config: (register: RegisterFunctions, context: WithDeclaredEnvVars<HookExtensionContext, ExactDeclarations>) => void) => HookEntry;
  defineEndpoint: (name: string, config: EnvEndpointHandler<ExactDeclarations> | {
    id: string;
    handler: EnvEndpointHandler<ExactDeclarations>;
  }) => EndpointEntry;
  defineOperationApi: <Options = Record<string, unknown>>(name: string, config: EnvOperationApiConfig<Options, ExactDeclarations>) => OperationApiEntry;
  defineMigration: (name: string, config: MigrationConfig) => MigrationEntry;
}
/**
 * Declare the variables an extension reads, for the API to check at boot and
 * cast as declared, and get back the entry helpers whose `context.env` knows
 * their types.
 * For bundles only: a standalone extension casts what it reads off `env` itself.
 * The prefix may hold several words, so sit under a core one (`DB_VACUUM_`),
 * but never be one of core's (`DB_`).
 * A variable without a default is required: left unset, it fails the boot.
 * An optional one takes a `false` default, as core's do.
 * One with `values` has no `false` form: it is required or defaults to one of
 * its values.
 *
 * ```ts
 * const subscriptionsEnv = defineEnv({
 * 	prefix: 'SUBSCRIPTIONS_',
 * 	vars: {
 * 		SUBSCRIPTIONS_TRIAL_DAYS: { type: 'number', default: 14 },
 * 		SUBSCRIPTIONS_PLAN_ID: { type: 'number' },
 * 		SUBSCRIPTIONS_MAX_SEATS: { type: 'false | number', default: false },
 * 	},
 * });
 *
 * subscriptionsEnv.defineHook('trials', (register, { env }) => {
 * 	env.SUBSCRIPTIONS_TRIAL_DAYS; // number
 * 	env.SUBSCRIPTIONS_PLAN_ID; // number
 * 	env.SUBSCRIPTIONS_MAX_SEATS; // false | number
 * });
 * ```
 */
declare function defineEnv<const ExactDeclarations extends EnvVarDeclarations>(extensionEnv: ExtensionEnvVars<ExactDeclarations>): ExtensionEnvVarsHelpers<ExactDeclarations>;
//#endregion
export { ExtensionDeclaredEnvVars, ExtensionEnvVars, ExtensionEnvVarsHelpers, WithDeclaredEnvVars, defineEnv };