import { createError, ErrorCode } from '@directus/errors';
import { listAuthProviderNames } from '../../utils/list-auth-provider-names.js';
import {
	describeProviders,
	listPasswordProviderNames,
	toProviderLabel,
} from './provider-labels.js';

type AddressNotVouchedExtensions = {
	provider: string;
	address: string;
	/** `public_registration` is on: the refused person can sign up */
	publicRegistration: boolean;
};

/** 177.2 A: the SSO provider sends an address it did not verify */
export const AddressNotVouchedError = createError<AddressNotVouchedExtensions>(
	ErrorCode.AddressNotVouched,
	({ provider, address, publicRegistration }) => {
		const passwordProviderNames = listPasswordProviderNames();

		const otherLabels = listAuthProviderNames()
			.filter((providerName) => {
				return providerName !== provider
					&& !passwordProviderNames.includes(providerName);
			})
			.map(toProviderLabel);

		const otherList = otherLabels.length > 0
			? ` (${otherLabels.join(', ')})`
			: '';

		const passwordOffer = publicRegistration && passwordProviderNames.length > 0
			? ' or with a password'
			: '';

		return `${toProviderLabel(provider)} doesn't vouch for`
			+ ` ${JSON.stringify(address)}.`
			+ ' Sign in with an external provider that verified your email'
			+ `${otherList}${passwordOffer}, please.`;
	},
	403,
);

/** 176 A: the SSO provider sends no address */
export const AddressNotProvidedError = createError<{ provider: string }>(
	ErrorCode.AddressNotProvided,
	({ provider }) => {
		const providerLabel = toProviderLabel(provider);

		return `${providerLabel} sent no email address. Add one in ${providerLabel}`
			+ ' and verify it, then sign in again.';
	},
	403,
);

type AddressOnOtherAccountExtensions = {
	address: string;
	/** The names of the providers the other account logs in with */
	providers: string[];
	/** 173.1 A: proves the address to the login or the new account it offers */
	proof?: string;
	/** The SSO provider whose login proved the address */
	provider?: string;
	/** The proof also opens a new account */
	canRegister?: boolean;
	/** 173.3 A: the proof is a password reset of that very account */
	resetRefused?: boolean;
};

/** 173.1 A, 180.1 A: the proven address is another account's */
export const AddressOnOtherAccountError
	= createError<AddressOnOtherAccountExtensions>(
		ErrorCode.AddressOnOtherAccount,
		({
			address,
			providers,
			proof,
			provider,
			canRegister,
			resetRefused,
		}) => {
			if (proof === undefined) {
				const loginOffer = providers.length > 0
					? ` Log in to it with ${describeProviders(providers)}.`
					: '';

				return `Another account uses ${JSON.stringify(address)}.${loginOffer}`;
			}

			const addOffer = provider === undefined
				? ''
				: ` to add ${toProviderLabel(provider)} there`;

			const registerOffer = canRegister
				? ', or open a new account'
				: '';

			if (resetRefused) {
				const registerWith = canRegister
					? `${registerOffer} with ${JSON.stringify(address)}`
					: '';

				return `This account also opens with ${describeProviders(providers)}.`
					+ ' Log in with it to confirm the account is yours'
					+ `${registerWith}.`;
			}

			return `${JSON.stringify(address)} is on another account.`
				+ ` Log in to it${addOffer}${registerOffer}.`;
		},
		409,
	);

/** 185 A: a mailed link also needs the account, logged in or its password */
export const AccountLoginRequiredError = createError<{ providers: string[] }>(
	ErrorCode.AccountLoginRequired,
	({ providers }) => {
		return providers.length > 0
			? `Log in to the account first, with ${describeProviders(providers)}.`
			: 'Log in to the account first.';
	},
	403,
);

/** 452 A, 474 A: a proof an SSO login minted, sent from another browser */
export const ProofOfOtherBrowserError = createError<{ provider: string }>(
	ErrorCode.ProofOfOtherBrowser,
	({ provider }) => {
		return 'This proof was opened in another browser. Sign in with'
			+ ` ${provider} again from this one.`;
	},
	403,
);
