<script setup lang="ts">
import { useApi } from '@directus/extensions-sdk';
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
import {
	type ActivationProgress,
	BILLING_PERIODS,
	type BillingChoice,
	clickPricePlan,
	composeActivationSteps,
	composeAmountUnit,
	composeInvoiceLine,
	composePickLine,
	composePriceButtonLabel,
	composeProviderLabel,
	composeSubscriptionLines,
	type ExamplesPlan,
	filterPeriodPlans,
	isLiveSubscription,
	isManaged,
	groupPlanCards,
	hasNoRenewingSubscription,
	isActivationClosable,
	isActivationFinished,
	isUnlockedPlan,
	type MineSubscription,
	NO_INVOICE_LINE,
	NO_SUBSCRIPTION_LINE,
	normalizeCustomAmount,
	type PaidCheckout,
	pickChosenPlan,
	type PlanCard,
	PROVIDER_ADVICE_LINE,
	readAmountCents,
	readBillingPeriod,
	readCardFeatures,
	readConfirmProgress,
	readMineProgress,
	readOtherProvider,
	readPaidCheckout,
	readTriedProgress,
	readPeriodSliderEnd,
	readMarkLeft,
	readPriceMarks,
	readPlanCents,
	type SubscriptionInvoice,
	composePreviewLines,
} from './compose-module-lines.js';

const PLAN_CODES = [
	'basic-month',
	'basic-year',
	'team-month',
	'team-year',
	'pro-month',
	'pro-year',
];

const ACTIVATION_STEP_ICONS = {
	waiting: 'radio_button_unchecked',
	current: 'pending',
	done: 'check_circle',
	failed: 'error',
};

const TIP_TITLE = 'Promote this app with a tip';

const REFRESH_MILLISECONDS = 1500;

/** Stripe.js matches the API version the bundle's stripe client pins. */
const PROVIDER_SCRIPTS: Record<string, string> = {
	stripe: 'https://js.stripe.com/endive/stripe.js',
	mollie: 'https://js.mollie.com/v2/mollie.js',
};

/**
 * `/subscriptions/mine` lists no unpaid row, so the in-page checkout's
 * subscription is kept here across the provider's redirect back.
 */
const PAID_CHECKOUT_KEY = 'subscriptions-examples:checkout';

/**
 * Mollie's form goes back to this page with this fragment only: the browser
 * stays on the same document instead of reloading it.
 */
const MOLLIE_PAID_HASH = '#mollie-paid';

type CheckoutAnswer =
	| { subscription: number; url: string }
	| {
		subscription: number;
		client_token: string;
		publishable_key: string | null;
	};

type StripeCheckout = {
	createPaymentElement: () => {
		mount: (formTarget: HTMLElement) => void;
		on: (eventName: 'ready', readyHandler: () => void) => void;
	};
	loadActions: () => Promise<{
		actions?: {
			confirm: (confirmOptions: { redirect: 'if_required' }) => Promise<
				{ type: 'success' } | { type: 'error'; error: { message: string } }
			>;
		};
		error?: { message: string };
	}>;
};

type ProviderGlobals = {
	Stripe?: (publishableKey: string) => {
		initCheckoutElementsSdk: (
			sdkOptions: { clientSecret: string },
		) => StripeCheckout;
	};
	Mollie?: {
		Checkout: (clientToken: string, checkoutOptions: { locale: string }) => {
			create: (componentName: string) => {
				mount: (formTarget: HTMLElement) => void;
			};
		};
	};
};

const loadedScripts = new Map<string, Promise<void>>();

// The extensions SDK cannot bundle an SFC <style> block, so the module styles
// its elements inline, from Directus's own theme variables.
const MODULE_STYLES = {
	headerIcon: {
		'--v-button-background-color-disabled': 'var(--theme--primary-background)',
		'--v-button-color-disabled': 'var(--theme--primary)',
	},
	modulePage: {
		display: 'flex',
		flexDirection: 'column',
		gap: '20px',
		maxWidth: '960px',
		padding: 'var(--content-padding)',
		paddingBottom: 'var(--content-padding-bottom)',
	},
	planGrid: {
		display: 'grid',
		gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))',
		gap: '20px',
	},
	cardBox: {
		display: 'flex',
		flexDirection: 'column',
		gap: '12px',
		padding: '20px',
		border: 'var(--theme--border-width) solid'
			+ ' var(--theme--form--field--input--border-color)',
		borderRadius: 'var(--theme--border-radius)',
		backgroundColor: 'var(--theme--background-subdued)',
	},
	cardTitle: {
		color: 'var(--theme--foreground-accent)',
		fontWeight: '600',
		fontSize: '18px',
	},
	actionRow: {
		display: 'flex',
		flexWrap: 'wrap',
		alignItems: 'center',
		gap: '8px',
	},
	beneficiaryRow: {
		display: 'flex',
		alignItems: 'center',
		gap: '8px',
	},
	growingCell: { flex: '1 1 200px' },
	providersSwitch: {
		display: 'flex',
		alignItems: 'center',
		gap: '4px',
	},
	checkoutForm: { minHeight: '200px' },
	pickedCard: {
		borderColor: 'var(--theme--primary)',
		backgroundColor: 'var(--theme--primary-background)',
	},
	featureList: { margin: '0', paddingLeft: '20px' },
	priceColumn: {
		display: 'flex',
		flexDirection: 'column',
		gap: '8px',
	},
	tipTitle: { fontWeight: '600' },
	sliderCell: {
		position: 'relative',
		flex: '1 1 200px',
		paddingBottom: '16px',
	},
	// The slider's input paints the page background: cleared, the marks behind
	// it show through its track.
	clearSlider: {
		'position': 'relative',
		'zIndex': '1',
		'--theme--background': 'transparent',
	},
	// The needle's own shape, an 8px ring of 4px, in grey.
	priceMark: {
		position: 'absolute',
		top: '6px',
		width: '8px',
		height: '8px',
		marginLeft: '-4px',
		borderRadius: '50%',
		boxShadow: '0 0 0 4px var(--theme--foreground-subdued)',
		zIndex: '0',
		pointerEvents: 'none',
	},
	markLabel: {
		position: 'absolute',
		top: '26px',
		transform: 'translateX(-50%)',
		fontSize: '12px',
		color: 'var(--theme--foreground-subdued)',
		whiteSpace: 'nowrap',
		pointerEvents: 'none',
	},
	amountRow: {
		display: 'flex',
		alignItems: 'center',
		gap: '20px',
	},
	amountInput: { flex: '0 0 140px' },
} as const;

type ProvidersMode = 'fake' | 'real';

const PROVIDERS_SWITCH = [
	{ mode: 'fake', icon: 'science', label: 'Fake providers' },
	{ mode: 'real', icon: 'public', label: 'Real (test mode)' },
] as const;

const directusApi = useApi();

const examplesPlans = ref<ExamplesPlan[]>([]);
const mineSubscriptions = ref<MineSubscription[]>([]);

/** The period of the price button clicked last, and the amount typed or slid. */
const billingChoice = ref<BillingChoice>({
	pickedPeriod: 'monthly',
	amountText: '',
});

/** Under this width the marks keep no price label. */
const PHONE_QUERY = '(max-width: 600px)';

const isPhoneWidth = ref(false);
const beneficiaryEmails = ref<Record<number, string>>({});

/** The invoices of each subscription whose list is open. */
const shownInvoices = ref<Record<number, SubscriptionInvoice[]>>({});
const moduleError = ref<string | null>(null);
const isLoaded = ref(false);
const providersMode = ref<ProvidersMode | null>(null);
const isRealAvailable = ref(false);

/** The provider whose form is mounted in the page, null while none is. */
const inPageProvider = ref<string | null>(null);
const checkoutForm = ref<HTMLElement | null>(null);
/** Stripe refuses confirm() before its form is ready or once it is gone. */
const isStripePayable = ref(false);

/** Each provider that answered 503 to a checkout, with its message. */
const unavailableProviders = ref<Record<string, string>>({});

let stripeCheckout: StripeCheckout | null = null;

type PreviewedCheckout = {
	checkoutChoice: Omit<PaidCheckout, 'subscription'>;
	previewLines: { label: string; amountText: string }[];
	/** Why Mollie charges today while the credit pays whole periods. */
	dueTodayNote: string | null;
	/** Echoed by the checkout, so it credits what the preview showed. */
	creditedAt: string;
};

/** The checkout the user is reading the charge of, null while closed. */
const previewedCheckout = ref<PreviewedCheckout | null>(null);

/** The paid checkout the activation dialog follows, null while closed. */
const activationCheckout = ref<PaidCheckout | null>(null);

const activationProgress = ref<ActivationProgress>({
	doneSteps: 0,
	failure: null,
});

let activationTries = 0;

/** Shut while the provider's form still waits for the payment. */
const isActivationOpen = computed(() => {
	return activationCheckout.value !== null && inPageProvider.value === null;
});

const activationSteps = computed(() => {
	return composeActivationSteps(activationProgress.value);
});

const providersTooltip = computed(() => {
	return isRealAvailable.value
		? 'Real: Stripe and Mollie in test mode, their own checkout pages, no'
		+ ' money moves. Fake: this preview\'s own pay page.'
		: 'This preview has no real Stripe and Mollie test keys: only a run the'
		+ ' repository\'s owner starts on one of its own branches gets them.';
});

const planCards = computed(() => groupPlanCards(examplesPlans.value));

const amountCents = computed(() => {
	return readAmountCents(billingChoice.value.amountText);
});

const amountPick = computed(() => {
	return pickChosenPlan(examplesPlans.value, billingChoice.value);
});

const sliderEndAmount = computed(() => {
	return readPeriodSliderEnd(
		examplesPlans.value,
		billingChoice.value.pickedPeriod,
	);
});

/** The one needle: the typed or slid amount, pinned at the slider's end. */
const pickedNeedleAmount = computed(() => {
	return Math.min((amountCents.value ?? 0) / 100, sliderEndAmount.value);
});

const amountCurrency = computed(() => {
	return examplesPlans.value[0]?.currency ?? '';
});

const priceMarks = computed(() => {
	return readPriceMarks(examplesPlans.value, billingChoice.value.pickedPeriod);
});

function readPickedPeriodPlan(planCard: PlanCard): ExamplesPlan | null {
	return planCard.periodPlans[billingChoice.value.pickedPeriod] ?? null;
}

function isUnlockedPrice(examplesPlan: ExamplesPlan): boolean {
	return readBillingPeriod(examplesPlan) === billingChoice.value.pickedPeriod
		&& isUnlockedPlan(examplesPlan, amountCents.value);
}

function isPickedPrice(examplesPlan: ExamplesPlan): boolean {
	return amountPick.value?.pickedPlan.code === examplesPlan.code;
}

/** A card is unlocked when its plan of the picked period is. */
function isUnlockedCard(planCard: PlanCard): boolean {
	const periodPlan = readPickedPeriodPlan(planCard);

	return periodPlan !== null && isUnlockedPrice(periodPlan);
}

function isPickedCard(planCard: PlanCard): boolean {
	const periodPlan = readPickedPeriodPlan(planCard);

	return periodPlan !== null && isPickedPrice(periodPlan);
}

function typeAmount(amountText: string): void {
	billingChoice.value = { ...billingChoice.value, amountText };
}

function clickPriceButton(examplesPlan: ExamplesPlan): void {
	billingChoice.value = clickPricePlan(examplesPlan);
}

let refreshTimer: ReturnType<typeof setInterval> | undefined;

const liveSubscriptions = computed(() => {
	const checkedAt = new Date();

	return mineSubscriptions.value.filter((mineSubscription) => {
		return isLiveSubscription(mineSubscription, checkedAt);
	});
});

function findPlan(planCode: string): ExamplesPlan | undefined {
	return examplesPlans.value.find((examplesPlan) => {
		return examplesPlan.code === planCode;
	});
}

function readErrorMessage(requestError: unknown): string {
	const responseErrors = (requestError as {
		response?: { data?: { errors?: { message: string }[] } };
	}).response?.data?.errors;

	return responseErrors?.[0]?.message ?? String(requestError);
}

function readErrorCode(requestError: unknown): string | undefined {
	return (requestError as {
		response?: { data?: { errors?: { extensions?: { code?: string } }[] } };
	}).response?.data?.errors?.[0]?.extensions?.code;
}

async function loadSubscriptions(): Promise<void> {
	const [plansResponse, mineResponse] = await Promise.all([
		directusApi.get('/items/subscription_plans', {
			params: {
				fields: 'code,name,amount,currency,interval,beneficiaries_max'
					+ ',features',
				filter: { code: { _in: PLAN_CODES } },
				sort: 'amount',
			},
		}),
		directusApi.get('/subscriptions/mine'),
	]);

	examplesPlans.value = plansResponse.data.data;

	// The amount starts at the cheapest monthly plan, sorted by amount first.
	const cheapestPlan = filterPeriodPlans(examplesPlans.value, 'monthly')[0];

	if (!isLoaded.value && cheapestPlan !== undefined) {
		billingChoice.value = clickPricePlan(cheapestPlan);
	}

	mineSubscriptions.value = mineResponse.data.data;
	isLoaded.value = true;
}

type ProvidersModeAnswer = { mode: ProvidersMode; real_available: boolean };

function storeProvidersMode(modeAnswer: ProvidersModeAnswer): void {
	providersMode.value = modeAnswer.mode;
	isRealAvailable.value = modeAnswer.real_available;
}

async function loadProvidersMode(): Promise<void> {
	const modeResponse = await directusApi.get(
		'/subscriptions-examples/providers-mode',
	);

	storeProvidersMode(modeResponse.data.data);
}

function pickProvidersMode(pickedMode: ProvidersMode): Promise<void> {
	return runAction(async () => {
		const modeResponse = await directusApi.put(
			'/subscriptions-examples/providers-mode',
			{ mode: pickedMode },
		);

		storeProvidersMode(modeResponse.data.data);
	});
}

async function runAction(moduleAction: () => Promise<unknown>): Promise<void> {
	moduleError.value = null;

	try {
		await moduleAction();
		await loadSubscriptions();
	}
	catch (requestError) {
		moduleError.value = readErrorMessage(requestError);
	}
}

function subscribePickedPlan(providerName: string): Promise<void> {
	return runAction(async () => {
		if (amountPick.value === null) {
			throw new Error(
				'No plan is unlocked at'
				+ ` ${JSON.stringify(billingChoice.value.amountText)}`,
			);
		}

		// The plan's price plus the extra, charged as one subscription amount.
		const checkoutChoice = {
			plan: amountPick.value.pickedPlan.code,
			provider: providerName,
			...amountPick.value.extraCents === 0
				? {}
				: {
					custom_amount: normalizeCustomAmount(billingChoice.value.amountText),
				},
		};

		const previewResponse = await directusApi.post(
			'/subscriptions/checkout/preview',
			checkoutChoice,
		);

		previewedCheckout.value = {
			checkoutChoice,
			previewLines: composePreviewLines(previewResponse.data.data),
			dueTodayNote: previewResponse.data.data.due_today_note ?? null,
			creditedAt: previewResponse.data.data.credited_at,
		};
	});
}

/** The user saw what is due today: on to the provider's page. */
function continuePreviewedCheckout(): Promise<void> {
	const { checkoutChoice, creditedAt }
		= previewedCheckout.value as PreviewedCheckout;

	previewedCheckout.value = null;

	return runAction(() => startCheckout(checkoutChoice, creditedAt));
}

async function startCheckout(
	checkoutChoice: Omit<PaidCheckout, 'subscription'>,
	creditedAt?: string,
): Promise<void> {
	const checkoutAnswer = await postCheckout({
		...checkoutChoice,
		...creditedAt === undefined
			? {}
			: { credited_at: creditedAt },
		redirect_url: checkoutChoice.provider === 'mollie'
			? composeMollieRedirectUrl()
			: window.location.href,
	});

	// Kept before a redirect too: the return opens the activation dialog.
	sessionStorage.setItem(PAID_CHECKOUT_KEY, JSON.stringify({
		...checkoutChoice,
		subscription: checkoutAnswer.subscription,
	}));

	if ('url' in checkoutAnswer) {
		window.location.assign(checkoutAnswer.url);

		return;
	}

	await mountInPageCheckout(checkoutChoice.provider, checkoutAnswer);
	openActivation();
}

/** The pending row stays for the bundle's sweep; a new checkout is paid. */
function payAgain(providerName: string): Promise<void> {
	const unpaidCheckout = activationCheckout.value as PaidCheckout;

	closeActivation();

	return runAction(() => {
		return startCheckout({
			plan: unpaidCheckout.plan,
			provider: providerName,
			...unpaidCheckout.custom_amount === undefined
				? {}
				: { custom_amount: unpaidCheckout.custom_amount },
		});
	});
}

function composeMollieRedirectUrl(): string {
	const redirectUrl = new URL(window.location.href);

	redirectUrl.hash = MOLLIE_PAID_HASH;

	return redirectUrl.toString();
}

/**
 * Paid in Mollie's form: confirmed the way Stripe's in-page payment is, then
 * the fragment is dropped so a reload does not confirm it again.
 */
async function returnFromMollieForm(): Promise<void> {
	if (window.location.hash !== MOLLIE_PAID_HASH) {
		return;
	}

	window.removeEventListener('hashchange', handleMollieHashChange);

	inPageProvider.value = null;
	resumeActivation();

	window.history.replaceState(
		window.history.state,
		'',
		`${window.location.pathname}${window.location.search}`,
	);
}

function handleMollieHashChange(): void {
	void returnFromMollieForm();
}

async function postCheckout(
	checkoutBody: Record<string, string>,
): Promise<CheckoutAnswer> {
	try {
		const checkoutResponse = await directusApi.post(
			'/subscriptions/checkout',
			checkoutBody,
		);

		return checkoutResponse.data.data;
	}
	catch (requestError) {
		// Greyed out: the other provider is the one left to pay with.
		if (readErrorCode(requestError) === 'PROVIDER_UNAVAILABLE') {
			unavailableProviders.value[checkoutBody['provider'] as string]
				= readErrorMessage(requestError);
		}

		throw requestError;
	}
}

function loadProviderScript(providerName: string): Promise<void> {
	const scriptUrl = PROVIDER_SCRIPTS[providerName];

	if (scriptUrl === undefined) {
		throw new Error(
			`No in-page form is known for provider ${JSON.stringify(providerName)}`,
		);
	}

	const loadingScript = loadedScripts.get(scriptUrl)
		?? new Promise<void>((resolve, reject) => {
			const scriptElement = document.createElement('script');

			scriptElement.src = scriptUrl;
			scriptElement.addEventListener('load', () => resolve());

			scriptElement.addEventListener('error', () => {
				loadedScripts.delete(scriptUrl);
				scriptElement.remove();
				reject(new Error(`${JSON.stringify(scriptUrl)} did not load`));
			});

			document.head.append(scriptElement);
		});

	loadedScripts.set(scriptUrl, loadingScript);

	return loadingScript;
}

async function mountInPageCheckout(
	providerName: string,
	{ client_token: clientToken, publishable_key: publishableKey }: {
		client_token: string;
		publishable_key: string | null;
	},
): Promise<void> {
	await loadProviderScript(providerName);
	inPageProvider.value = providerName;
	await nextTick();

	const formTarget = checkoutForm.value as HTMLElement;
	const providerGlobals = window as unknown as ProviderGlobals;

	if (providerName === 'stripe') {
		if (providerGlobals.Stripe === undefined || publishableKey === null) {
			throw new Error('Stripe.js or the publishable key is missing');
		}

		stripeCheckout = providerGlobals.Stripe(publishableKey)
			.initCheckoutElementsSdk({ clientSecret: clientToken });

		isStripePayable.value = false;

		const paymentElement = stripeCheckout.createPaymentElement();

		paymentElement.on('ready', () => {
			isStripePayable.value = true;
		});

		paymentElement.mount(formTarget);

		return;
	}

	if (providerGlobals.Mollie === undefined) {
		throw new Error('Mollie.js loaded without its Mollie global');
	}

	// The component pays on its own and goes to the checkout's redirect_url,
	// this page plus #mollie-paid: a same-document fragment navigation when it
	// goes straight there, a fresh load after a 3-D Secure trip.
	window.addEventListener('hashchange', handleMollieHashChange);

	providerGlobals.Mollie.Checkout(clientToken, { locale: 'en-US' })
		.create('methods-component')
		.mount(formTarget);
}

function payWithStripe(): Promise<void> {
	isStripePayable.value = false;

	return runAction(async () => {
		const loadedActions = await (stripeCheckout as StripeCheckout)
			.loadActions();

		if (loadedActions.actions === undefined) {
			throw new Error(
				`Stripe refused the checkout:`
				+ ` ${JSON.stringify(loadedActions.error?.message)}`,
			);
		}

		// A card pays here; a redirect method, 3-D Secure among them, still
		// leaves for return_url and comes back to the activation dialog.
		const confirmResult = await loadedActions.actions.confirm({
			redirect: 'if_required',
		});

		if (confirmResult.type === 'error') {
			isStripePayable.value = true;

			throw new Error(confirmResult.error.message);
		}

		// Paid with no redirect: followed the way a return is.
		inPageProvider.value = null;
		stripeCheckout = null;
		resumeActivation();
	});
}

function closeInPageCheckout(): void {
	window.removeEventListener('hashchange', handleMollieHashChange);
	inPageProvider.value = null;
	stripeCheckout = null;
	closeActivation();
}

/** Reopened by a reload while the tab's paid checkout is kept. */
function openActivation(): void {
	activationCheckout.value = readPaidCheckout(
		sessionStorage.getItem(PAID_CHECKOUT_KEY),
	);

	resumeActivation();
}

/** Polls again from the failed step, with fresh tries. */
function resumeActivation(): void {
	activationProgress.value = {
		doneSteps: activationProgress.value.doneSteps,
		failure: null,
	};

	activationTries = 0;
}

function closeActivation(): void {
	sessionStorage.removeItem(PAID_CHECKOUT_KEY);
	activationCheckout.value = null;
	activationProgress.value = { doneSteps: 0, failure: null };
}

/**
 * Mollie sends no webhook for an in-page payment: the bundle is asked to look
 * the paid payment up, then `/subscriptions/mine` to show it active. Its
 * lookup is queued unseen, and `/subscriptions/mine` lists no expired row:
 * the confirm, sent again until the row shows active, tells a payment never
 * made.
 */
async function advanceActivation(paidCheckout: PaidCheckout): Promise<void> {
	activationTries += 1;

	try {
		if (activationProgress.value.doneSteps < 2) {
			const confirmResponse = await directusApi.post(
				'/subscriptions/checkout/confirm',
				{ subscription: paidCheckout.subscription },
			);

			activationProgress.value = readConfirmProgress(confirmResponse.data.data);
		}

		if (activationProgress.value.doneSteps >= 1) {
			await loadSubscriptions();

			activationProgress.value = readMineProgress(
				mineSubscriptions.value,
				paidCheckout.subscription,
			);
		}
	}
	catch (requestError) {
		activationProgress.value = {
			doneSteps: activationProgress.value.doneSteps,
			failure: { kind: 'request', message: readErrorMessage(requestError) },
		};

		return;
	}

	if (activationProgress.value.doneSteps === activationSteps.value.length) {
		closeActivation();

		return;
	}

	activationProgress.value = readTriedProgress(
		activationProgress.value,
		activationTries,
	);
}

let isActivationPolling = false;

/**
 * Polls the dialog's step until it finishes, else refreshes the page. A tick
 * landing while a poll still runs is skipped, so no confirm is sent twice.
 */
async function refreshModule(): Promise<void> {
	if (isActivationOpen.value
		&& !isActivationFinished(activationProgress.value)) {
		if (isActivationPolling) {
			return;
		}

		isActivationPolling = true;

		try {
			await advanceActivation(activationCheckout.value as PaidCheckout);
		}
		finally {
			isActivationPolling = false;
		}

		return;
	}

	return loadSubscriptions();
}

function addBeneficiary(subscriptionId: number): Promise<void> {
	return runAction(async () => {
		await directusApi.post('/subscriptions/beneficiaries', {
			subscription: subscriptionId,
			email: beneficiaryEmails.value[subscriptionId]?.trim() ?? '',
		});

		beneficiaryEmails.value[subscriptionId] = '';
	});
}

function removeBeneficiary(
	subscriptionId: number,
	beneficiaryEmail: string,
): Promise<void> {
	return runAction(() => {
		return directusApi.delete('/items/subscription_beneficiaries', {
			data: {
				query: {
					filter: {
						subscription: { _eq: subscriptionId },
						user: { email: { _eq: beneficiaryEmail } },
					},
				},
			},
		});
	});
}

function changeRenewal(
	subscriptionId: number,
	renewalAction: 'cancel' | 'resume',
): Promise<void> {
	return runAction(() => {
		return directusApi.post(`/subscriptions/${renewalAction}`, {
			subscription: subscriptionId,
		});
	});
}

async function toggleInvoices(subscriptionId: number): Promise<void> {
	if (shownInvoices.value[subscriptionId] !== undefined) {
		delete shownInvoices.value[subscriptionId];

		return;
	}

	moduleError.value = null;

	try {
		const invoicesResponse = await directusApi.get(
			`/subscriptions/${subscriptionId}/invoices`,
		);

		shownInvoices.value[subscriptionId] = invoicesResponse.data.data;
	}
	catch (requestError) {
		moduleError.value = readErrorMessage(requestError);
	}
}

function readPhoneWidth(phoneQuery: MediaQueryList | MediaQueryListEvent) {
	isPhoneWidth.value = phoneQuery.matches;
}

const phoneMedia = window.matchMedia(PHONE_QUERY);

onMounted(() => {
	readPhoneWidth(phoneMedia);
	phoneMedia.addEventListener('change', readPhoneWidth);
	// Back from a 3-D Secure trip, the page loads fresh with the fragment.
	void returnFromMollieForm();

	runAction(async () => {
		await loadProvidersMode();
		openActivation();
	});

	// The webhooks land after the pay page redirected here, and the bundle
	// syncs them in the background.
	refreshTimer = setInterval(() => {
		refreshModule()
			.catch((refreshError: unknown) => {
				moduleError.value = readErrorMessage(refreshError);
			});
	}, REFRESH_MILLISECONDS);
});

onUnmounted(() => {
	clearInterval(refreshTimer);
	phoneMedia.removeEventListener('change', readPhoneWidth);
	window.removeEventListener('hashchange', handleMollieHashChange);
});
</script>

<template>
  <private-view title="Subscriptions">
    <template #title-outer:prepend>
      <v-button
        rounded
        :style="MODULE_STYLES.headerIcon"
        icon
        exact
        disabled
      >
        <v-icon name="card_membership" />
      </v-button>
    </template>

    <template #actions>
      <div
        v-if="providersMode !== null"
        v-tooltip.bottom="providersTooltip"
        class="examples-providers-switch"
        :style="MODULE_STYLES.providersSwitch"
      >
        <v-button
          v-for="switchOption in PROVIDERS_SWITCH"
          :key="switchOption.mode"
          small
          :secondary="providersMode !== switchOption.mode"
          :disabled="switchOption.mode === 'real' && !isRealAvailable"
          @click="pickProvidersMode(switchOption.mode)"
        >
          <v-icon
            :name="switchOption.icon"
            left
          />
          {{ switchOption.label }}
        </v-button>
      </div>
    </template>

    <div
      class="examples-module"
      :style="MODULE_STYLES.modulePage"
    >
      <v-notice
        v-if="moduleError !== null"
        type="danger"
      >
        <span class="examples-error">{{ moduleError }}</span>
      </v-notice>

      <template v-if="isLoaded && hasNoRenewingSubscription(liveSubscriptions)">
        <div
          class="examples-plans"
          :style="MODULE_STYLES.planGrid"
        >
          <div
            v-for="planCard in planCards"
            :key="planCard.cardName"
            class="examples-plan"
            :style="[
              MODULE_STYLES.cardBox,
              isPickedCard(planCard)
                ? MODULE_STYLES.pickedCard
                : {},
            ]"
            :data-plan="planCard.cardName"
            :data-unlocked="isUnlockedCard(planCard)"
            :data-picked="isPickedCard(planCard)"
          >
            <p
              class="examples-line"
              :style="MODULE_STYLES.cardTitle"
            >
              {{ planCard.cardName }}
            </p>
            <ul
              v-if="readCardFeatures(planCard).length > 0"
              class="examples-features"
              :style="MODULE_STYLES.featureList"
            >
              <li
                v-for="cardFeature in readCardFeatures(planCard)"
                :key="cardFeature"
              >
                {{ cardFeature }}
              </li>
            </ul>
            <div :style="MODULE_STYLES.priceColumn">
              <template
                v-for="billingPeriod in BILLING_PERIODS"
                :key="billingPeriod"
              >
                <v-button
                  v-if="planCard.periodPlans[billingPeriod] !== undefined"
                  small
                  class="examples-price"
                  :secondary="!isPickedPrice(
                    planCard.periodPlans[billingPeriod] as ExamplesPlan,
                  )"
                  :data-period="billingPeriod"
                  :data-unlocked="isUnlockedPrice(
                    planCard.periodPlans[billingPeriod] as ExamplesPlan,
                  )"
                  :data-picked="isPickedPrice(
                    planCard.periodPlans[billingPeriod] as ExamplesPlan,
                  )"
                  @click="clickPriceButton(
                    planCard.periodPlans[billingPeriod] as ExamplesPlan,
                  )"
                >
                  {{ composePriceButtonLabel(
                    planCard.periodPlans[billingPeriod] as ExamplesPlan,
                  ) }}
                </v-button>
              </template>
            </div>
          </div>
        </div>
        <div
          class="examples-amount"
          :style="MODULE_STYLES.cardBox"
        >
          <p
            class="examples-tip-title"
            :style="MODULE_STYLES.tipTitle"
          >
            {{ TIP_TITLE }}
          </p>
          <div :style="MODULE_STYLES.amountRow">
            <div :style="MODULE_STYLES.sliderCell">
              <template
                v-for="priceMark in priceMarks"
                :key="priceMark.markLabel"
              >
                <div
                  class="examples-price-mark"
                  :data-label="priceMark.markLabel"
                  :style="{
                    ...MODULE_STYLES.priceMark,
                    left: readMarkLeft(priceMark.markPercent),
                  }"
                />
                <span
                  v-if="!isPhoneWidth"
                  class="examples-mark-label"
                  :style="{
                    ...MODULE_STYLES.markLabel,
                    left: readMarkLeft(priceMark.markPercent),
                  }"
                >
                  {{ priceMark.markLabel }}
                </span>
              </template>
              <v-slider
                :key="billingChoice.pickedPeriod"
                class="examples-slider"
                :style="MODULE_STYLES.clearSlider"
                :data-period="billingChoice.pickedPeriod"
                :model-value="pickedNeedleAmount"
                :min="0"
                :max="sliderEndAmount"
                :step="1"
                @update:model-value="(slidAmount: number) => typeAmount(
                  String(slidAmount),
                )"
              />
            </div>
            <div :style="MODULE_STYLES.amountInput">
              <v-input
                :model-value="billingChoice.amountText"
                aria-label="Amount"
                inputmode="decimal"
                small
                @update:model-value="typeAmount"
              >
                <template #append>
                  {{ composeAmountUnit(
                    amountCurrency,
                    billingChoice.pickedPeriod,
                  ) }}
                </template>
              </v-input>
            </div>
          </div>
          <p class="examples-pick">
            {{ composePickLine(amountPick) }}
          </p>
          <div :style="MODULE_STYLES.actionRow">
            <v-button
              small
              :disabled="amountPick === null
                || inPageProvider !== null
                || unavailableProviders['mollie'] !== undefined"
              @click="subscribePickedPlan('mollie')"
            >
              Subscribe with Mollie
            </v-button>
            <v-button
              small
              secondary
              :disabled="amountPick === null
                || inPageProvider !== null
                || unavailableProviders['stripe'] !== undefined"
              @click="subscribePickedPlan('stripe')"
            >
              Subscribe with Stripe
            </v-button>
          </div>
        </div>
        <div
          v-if="inPageProvider !== null"
          class="examples-checkout"
          :style="MODULE_STYLES.cardBox"
        >
          <div
            ref="checkoutForm"
            :style="MODULE_STYLES.checkoutForm"
          />
          <div :style="MODULE_STYLES.actionRow">
            <v-button
              v-if="inPageProvider === 'stripe'"
              small
              :disabled="!isStripePayable"
              @click="payWithStripe"
            >
              Pay
            </v-button>
            <v-button
              small
              secondary
              @click="closeInPageCheckout"
            >
              Close
            </v-button>
          </div>
        </div>
        <v-notice type="info">
          <span class="examples-advice">{{ PROVIDER_ADVICE_LINE }}</span>
        </v-notice>
        <v-notice
          v-if="liveSubscriptions.length === 0"
          type="info"
        >
          <span class="examples-line">{{ NO_SUBSCRIPTION_LINE }}</span>
        </v-notice>
      </template>

      <div
        v-for="mineSubscription in liveSubscriptions"
        :key="mineSubscription.id"
        class="examples-subscription"
        :style="MODULE_STYLES.cardBox"
      >
        <p
          v-for="(subscriptionLine, lineIndex) in composeSubscriptionLines(
            mineSubscription,
            findPlan(mineSubscription.plan.code),
          )"
          :key="subscriptionLine"
          class="examples-line"
          :style="lineIndex === 0
            ? MODULE_STYLES.cardTitle
            : undefined"
        >
          {{ subscriptionLine }}
        </p>

        <template v-if="isManaged(mineSubscription)">
          <div :style="MODULE_STYLES.actionRow">
            <v-button
              v-if="mineSubscription.cancel_at_period_end"
              small
              secondary
              @click="changeRenewal(mineSubscription.id, 'resume')"
            >
              <v-icon
                name="autorenew"
                left
              />
              Resume subscription
            </v-button>
            <v-button
              v-else
              small
              kind="danger"
              secondary
              @click="changeRenewal(mineSubscription.id, 'cancel')"
            >
              <v-icon
                name="event_busy"
                left
              />
              Cancel at period end
            </v-button>
            <v-button
              small
              secondary
              @click="toggleInvoices(mineSubscription.id)"
            >
              <v-icon
                name="receipt_long"
                left
              />
              Invoices
            </v-button>
          </div>

          <template v-if="shownInvoices[mineSubscription.id] !== undefined">
            <p
              v-if="shownInvoices[mineSubscription.id]?.length === 0"
              class="examples-line"
            >
              {{ NO_INVOICE_LINE }}
            </p>
            <div
              v-for="subscriptionInvoice in shownInvoices[mineSubscription.id]"
              :key="subscriptionInvoice.provider_reference"
              class="examples-invoice"
              :style="MODULE_STYLES.beneficiaryRow"
            >
              <v-icon
                name="receipt"
                small
              />
              <span
                class="examples-line"
                :style="{ flex: 1 }"
              >{{ composeInvoiceLine(subscriptionInvoice) }}</span>
              <a
                v-if="subscriptionInvoice.hosted_url !== null"
                :href="subscriptionInvoice.hosted_url"
                target="_blank"
                rel="noopener"
              >View</a>
              <a
                v-if="subscriptionInvoice.pdf_url !== null"
                :href="subscriptionInvoice.pdf_url"
                target="_blank"
                rel="noopener"
              >PDF</a>
            </div>
          </template>

          <div
            v-for="beneficiaryEmail in mineSubscription.beneficiaries ?? []"
            :key="beneficiaryEmail"
            class="examples-beneficiary"
            :style="MODULE_STYLES.beneficiaryRow"
          >
            <v-icon
              name="person"
              small
            />
            <span
              class="examples-line"
              :style="{ flex: 1 }"
            >{{ beneficiaryEmail }}</span>
            <v-button
              x-small
              secondary
              @click="removeBeneficiary(mineSubscription.id, beneficiaryEmail)"
            >
              Remove
            </v-button>
          </div>

          <div :style="MODULE_STYLES.actionRow">
            <div :style="MODULE_STYLES.growingCell">
              <v-input
                v-model="beneficiaryEmails[mineSubscription.id]"
                aria-label="Beneficiary email"
                placeholder="friend@example.com"
                type="email"
                small
              />
            </div>
            <v-button
              small
              @click="addBeneficiary(mineSubscription.id)"
            >
              Add
            </v-button>
          </div>
        </template>
      </div>
    </div>

    <v-dialog
      :model-value="previewedCheckout !== null"
      persistent
    >
      <v-card
        v-if="previewedCheckout !== null"
        class="examples-preview"
      >
        <v-card-title>Your first payment</v-card-title>
        <v-card-text>
          <div
            v-for="previewLine in previewedCheckout.previewLines"
            :key="previewLine.label"
            class="examples-preview-line"
            :style="MODULE_STYLES.beneficiaryRow"
          >
            <span>{{ previewLine.label }}</span>
            <span>{{ previewLine.amountText }}</span>
          </div>
          <v-notice
            v-if="previewedCheckout.dueTodayNote !== null"
            type="info"
          >
            <span class="examples-preview-note">
              {{ previewedCheckout.dueTodayNote }}
            </span>
          </v-notice>
        </v-card-text>
        <v-card-actions>
          <v-button
            secondary
            @click="previewedCheckout = null"
          >
            Cancel
          </v-button>
          <v-button @click="continuePreviewedCheckout">
            Continue to
            {{ composeProviderLabel(previewedCheckout.checkoutChoice.provider) }}
          </v-button>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <v-dialog
      :model-value="isActivationOpen"
      persistent
    >
      <v-card class="examples-activation">
        <v-card-title>Activating your subscription</v-card-title>
        <v-card-text>
          <div
            v-for="activationStep in activationSteps"
            :key="activationStep.label"
            class="examples-activation-step"
            :data-state="activationStep.stepState"
            :style="MODULE_STYLES.beneficiaryRow"
          >
            <v-progress-circular
              v-if="activationStep.stepState === 'current'"
              indeterminate
              small
            />
            <v-icon
              v-else
              :name="ACTIVATION_STEP_ICONS[activationStep.stepState]"
              small
            />
            <span>{{ activationStep.label }}</span>
          </div>
          <v-notice
            v-if="activationProgress.failure !== null"
            type="danger"
          >
            <span class="examples-activation-error">
              {{ activationProgress.failure.message }}
            </span>
          </v-notice>
          <v-notice
            v-if="activationProgress.waitNotice !== undefined"
            type="info"
          >
            <span class="examples-activation-wait">
              {{ activationProgress.waitNotice }}
            </span>
          </v-notice>
        </v-card-text>
        <v-card-actions v-if="activationCheckout !== null">
          <template v-if="activationProgress.failure?.kind === 'unpaid'">
            <span
              v-for="payProvider in [
                activationCheckout.provider,
                readOtherProvider(activationCheckout.provider),
              ]"
              :key="payProvider"
              v-tooltip="unavailableProviders[payProvider]"
            >
              <v-button
                :disabled="unavailableProviders[payProvider] !== undefined"
                @click="payAgain(payProvider)"
              >
                {{ payProvider === activationCheckout.provider
                  ? 'Pay again with'
                  : 'Pay with' }}
                {{ composeProviderLabel(payProvider) }}
              </v-button>
            </span>
          </template>
          <v-button
            v-else-if="activationProgress.failure?.kind === 'request'"
            @click="resumeActivation"
          >
            Retry
          </v-button>
          <v-button
            v-else-if="activationProgress.failure?.kind === 'slow'"
            @click="resumeActivation"
          >
            Check again
          </v-button>
          <v-button
            secondary
            :disabled="!isActivationClosable(activationProgress)"
            @click="closeActivation"
          >
            Close
          </v-button>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </private-view>
</template>

