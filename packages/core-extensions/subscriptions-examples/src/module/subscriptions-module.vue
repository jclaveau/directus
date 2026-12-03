<script setup lang="ts">
import { useApi } from '@directus/extensions-sdk';
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
import {
	BILLING_PERIODS,
	type BillingChoice,
	clickPricePlan,
	composeAmountUnit,
	composeInvoiceLine,
	composePickLine,
	composePriceButtonLabel,
	composeSubscriptionLines,
	type ExamplesPlan,
	filterPeriodPlans,
	isLiveSubscription,
	isManaged,
	groupPlanCards,
	isUnlockedPlan,
	type MineSubscription,
	NO_INVOICE_LINE,
	NO_SUBSCRIPTION_LINE,
	normalizeCustomAmount,
	pickChosenPlan,
	type PlanCard,
	PROVIDER_ADVICE_LINE,
	readAmountCents,
	readBillingPeriod,
	readCardFeatures,
	readPeriodSliderEnd,
	readPriceMarks,
	readPlanCents,
	type SubscriptionInvoice,
} from './compose-module-lines.js';

const PLAN_CODES = [
	'basic-month',
	'basic-year',
	'team-month',
	'team-year',
	'pro-month',
	'pro-year',
];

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

/** About 30 s of refreshes for the payment to turn paid after the redirect. */
const CONFIRM_TRIES_MAX = 20;

type CheckoutAnswer =
	| { subscription: number; url: string }
	| {
		subscription: number;
		client_token: string;
		publishable_key: string | null;
	};

type StripeCheckout = {
	createPaymentElement: () => { mount: (formTarget: HTMLElement) => void };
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
	unlockedCard: { borderColor: 'var(--theme--success)' },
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
	unlockedPrice: { outline: '2px solid var(--theme--success)' },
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

/** Each provider that answered 503 to a checkout, with its message. */
const unavailableProviders = ref<Record<string, string>>({});

let stripeCheckout: StripeCheckout | null = null;
let confirmTries = 0;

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

/** Where a needle at that percent sits: the input's ends are half a thumb in. */
function readMarkLeft(markPercent: number): string {
	return `calc(${markPercent}% + ${4 - markPercent * 0.08}px)`;
}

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

function readPriceButtonStyle(examplesPlan: ExamplesPlan) {
	return isUnlockedPrice(examplesPlan) && !isPickedPrice(examplesPlan)
		? MODULE_STYLES.unlockedPrice
		: {};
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
		const checkoutAnswer = await postCheckout({
			plan: amountPick.value.pickedPlan.code,
			provider: providerName,
			...amountPick.value.extraCents === 0
				? {}
				: {
					custom_amount: normalizeCustomAmount(billingChoice.value.amountText),
				},
			redirect_url: providerName === 'mollie'
				? composeMollieRedirectUrl()
				: window.location.href,
		});

		if ('url' in checkoutAnswer) {
			window.location.assign(checkoutAnswer.url);

			return;
		}

		sessionStorage.setItem(
			PAID_CHECKOUT_KEY,
			JSON.stringify(checkoutAnswer.subscription),
		);

		await mountInPageCheckout(providerName, checkoutAnswer);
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

	await runAction(async () => {
		inPageProvider.value = null;
		confirmTries = 0;
		await confirmReturnedCheckout();
	});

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

		stripeCheckout.createPaymentElement()
			.mount(formTarget);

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
		// leaves for return_url and comes back to confirmReturnedCheckout.
		const confirmResult = await loadedActions.actions.confirm({
			redirect: 'if_required',
		});

		if (confirmResult.type === 'error') {
			throw new Error(confirmResult.error.message);
		}

		// Paid with no redirect: confirmed the way a return is.
		inPageProvider.value = null;
		stripeCheckout = null;
		confirmTries = 0;
		await confirmReturnedCheckout();
	});
}

function closeInPageCheckout(): void {
	window.removeEventListener('hashchange', handleMollieHashChange);
	inPageProvider.value = null;
	stripeCheckout = null;
	sessionStorage.removeItem(PAID_CHECKOUT_KEY);
}

/**
 * Mollie sends no webhook for an in-page payment: the module asks the bundle
 * to look the paid payment up, until it is found or the tries run out.
 */
async function confirmReturnedCheckout(): Promise<void> {
	const storedSubscription = sessionStorage.getItem(PAID_CHECKOUT_KEY);

	if (storedSubscription === null || inPageProvider.value !== null) {
		return;
	}

	confirmTries += 1;
	let isConfirmDone = confirmTries >= CONFIRM_TRIES_MAX;

	try {
		const confirmResponse = await directusApi.post(
			'/subscriptions/checkout/confirm',
			{ subscription: JSON.parse(storedSubscription) },
		);

		const { status: checkoutStatus, sync_queued: isSyncQueued }
			= confirmResponse.data.data as { status: string; sync_queued: boolean };

		isConfirmDone ||= checkoutStatus !== 'pending' || isSyncQueued;
	}
	finally {
		// A refusal is shown by the caller; the last try stops the retries.
		if (isConfirmDone) {
			sessionStorage.removeItem(PAID_CHECKOUT_KEY);
		}
	}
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
	runAction(loadProvidersMode);

	// The webhooks land after the pay page redirected here, and the bundle
	// syncs them in the background.
	refreshTimer = setInterval(() => {
		confirmReturnedCheckout()
			.then(loadSubscriptions)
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

      <template v-if="isLoaded && liveSubscriptions.length === 0">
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
              isUnlockedCard(planCard)
                ? MODULE_STYLES.unlockedCard
                : {},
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
                  :style="readPriceButtonStyle(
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
        <v-notice type="info">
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
  </private-view>
</template>

