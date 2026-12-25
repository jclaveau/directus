import { listAuthProviderNames } from "../../utils/list-auth-provider-names.js";
import { describeProviders, listPasswordProviderNames, toProviderLabel } from "./provider-labels.js";
import { ErrorCode, createError } from "@directus/errors";

//#region src/auth/utils/address-errors.ts
/** 177.2 A: the SSO provider sends an address it did not verify */
const AddressNotVouchedError = createError(ErrorCode.AddressNotVouched, ({ provider, address, publicRegistration }) => {
	const passwordProviderNames = listPasswordProviderNames();
	const otherLabels = listAuthProviderNames().filter((providerName) => {
		return providerName !== provider && !passwordProviderNames.includes(providerName);
	}).map(toProviderLabel);
	const otherList = otherLabels.length > 0 ? ` (${otherLabels.join(", ")})` : "";
	const passwordOffer = publicRegistration && passwordProviderNames.length > 0 ? " or with a password" : "";
	return `${toProviderLabel(provider)} doesn't vouch for ${JSON.stringify(address)}. Sign in with an external provider that verified your email${otherList}${passwordOffer}, please.`;
}, 403);
/** 176 A: the SSO provider sends no address */
const AddressNotProvidedError = createError(ErrorCode.AddressNotProvided, ({ provider }) => {
	const providerLabel = toProviderLabel(provider);
	return `${providerLabel} sent no email address. Add one in ${providerLabel} and verify it, then sign in again.`;
}, 403);
/** 173.1 A, 180.1 A: the proven address is another account's */
const AddressOnOtherAccountError = createError(ErrorCode.AddressOnOtherAccount, ({ address, providers, proof, provider, canRegister, resetRefused }) => {
	if (proof === void 0) {
		const loginOffer = providers.length > 0 ? ` Log in to it with ${describeProviders(providers)}.` : "";
		return `Another account uses ${JSON.stringify(address)}.${loginOffer}`;
	}
	const addOffer = provider === void 0 ? "" : ` to add ${toProviderLabel(provider)} there`;
	const registerOffer = canRegister ? ", or open a new account" : "";
	if (resetRefused) {
		const registerWith = canRegister ? `${registerOffer} with ${JSON.stringify(address)}` : "";
		return `This account also opens with ${describeProviders(providers)}. Log in with it to confirm the account is yours${registerWith}.`;
	}
	return `${JSON.stringify(address)} is on another account. Log in to it${addOffer}${registerOffer}.`;
}, 409);
/** 185 A: a mailed link also needs the account, logged in or its password */
const AccountLoginRequiredError = createError(ErrorCode.AccountLoginRequired, ({ providers }) => {
	return providers.length > 0 ? `Log in to the account first, with ${describeProviders(providers)}.` : "Log in to the account first.";
}, 403);
/** 452 A, 474 A: a proof an SSO login minted, sent from another browser */
const ProofOfOtherBrowserError = createError(ErrorCode.ProofOfOtherBrowser, ({ provider }) => {
	return `This proof was opened in another browser. Sign in with ${provider} again from this one.`;
}, 403);

//#endregion
export { AccountLoginRequiredError, AddressNotProvidedError, AddressNotVouchedError, AddressOnOtherAccountError, ProofOfOtherBrowserError };