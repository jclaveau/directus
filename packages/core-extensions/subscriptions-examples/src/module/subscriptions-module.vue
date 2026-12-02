<script setup lang="ts">
import { useApi } from '@directus/extensions-sdk';
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
import {
	BILLING_PERIODS,
	type BillingChoice,
	type BillingPeriod,
	clickPeriodPlan,
	composeInvoiceLine,
	composePickLine,
	composePlanLine,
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
	pickTouchedPlan,
	type PlanCard,
	PROVIDER_ADVICE_LINE,
	readAmountCents,
	readHoverNeedlePercent,
	readPlanCents,
	readSliderEndAmount,
	slidePeriodAmount,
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

const PERIOD_LABELS: Record<BillingPeriod, string> = {
	monthly: 'Monthly',
	yearly: 'Yearly',
};

const PERIOD_UNITS: Record<BillingPeriod, string> = {
	monthly: 'mo',
	yearly: 'yr',
};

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
	unlockedCard: { borderColor: 'var(--theme--primary)' },
	pickedCard: { backgroundColor: 'var(--theme--primary-background)' },
	hoveredCard: {
		outline: '2px solid var(--theme--secondary)',
		outlineOffset: '2px',
	},
	sliderCell: { position: 'relative', flex: '1 1 200px' },
	hoverNeedle: {
		position: 'absolute',
		top: '0',
		bottom: '0',
		width: '2px',
		backgroundColor: 'var(--theme--secondary)',
		pointerEvents: 'none',
	},
	clickableCard: { cursor: 'pointer' },
	amountRow: {
		display: 'flex',
		alignItems: 'center',
		gap: '20px',
	},
	periodLabel: { flex: '0 0 70px' },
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

/** What each slider was typed or slid to, and the period touched last. */
const billingChoice = ref<BillingChoice>({
	touchedPeriod: 'monthly',
	periodAmounts: { monthly: '', yearly: '' },
});

/** The hovered plan, shown by a second needle on its period's slider. */
const hoveredPlan = ref<ExamplesPlan | null>(null);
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

const touchedAmountText = computed(() => {
	const { touchedPeriod, periodAmounts } = billingChoice.value;

	return periodAmounts[touchedPeriod];
});

const amountCents = computed(() => readAmountCents(touchedAmountText.value));

const amountPick = computed(() => {
	return pickTouchedPlan(examplesPlans.value, billingChoice.value);
});

function readTouchedPlan(planCard: PlanCard): ExamplesPlan | null {
	return planCard.periodPlans[billingChoice.value.touchedPeriod] ?? null;
}

/** A card is unlocked when its plan of the touched period is. */
function isUnlockedCard(planCard: PlanCard): boolean {
	const touchedPlan = readTouchedPlan(planCard);

	return touchedPlan !== null && isUnlockedPlan(touchedPlan, amountCents.value);
}

function isPickedCard(planCard: PlanCard): boolean {
	return amountPick.value?.pickedPlan.name === planCard.cardName;
}

function isHoveredCard(planCard: PlanCard): boolean {
	return hoveredPlan.value?.name === planCard.cardName;
}

function readPeriodEndAmount(billingPeriod: BillingPeriod): number {
	return readSliderEndAmount(
		filterPeriodPlans(examplesPlans.value, billingPeriod),
	);
}

/** The picked needle: the period's own amount, never the hovered plan. */
function readNeedleAmount(billingPeriod: BillingPeriod): number {
	const periodAmountText = billingChoice.value.periodAmounts[billingPeriod];
	const periodCents = readAmountCents(periodAmountText) ?? 0;

	return Math.min(periodCents / 100, readPeriodEndAmount(billingPeriod));
}

const amountCurrency = computed(() => {
	return examplesPlans.value[0]?.currency ?? '';
});

function typePeriodAmount(
	billingPeriod: BillingPeriod,
	amountText: string,
): void {
	billingChoice.value = slidePeriodAmount(
		billingChoice.value,
		billingPeriod,
		amountText,
	);
}

function clickPeriodButton(examplesPlan: ExamplesPlan): void {
	billingChoice.value = clickPeriodPlan(billingChoice.value, examplesPlan);
}

function readHoverNeedleStyle(
	billingPeriod: BillingPeriod,
): Record<string, string> | null {
	const needlePercent = readHoverNeedlePercent(
		hoveredPlan.value,
		billingPeriod,
		readPeriodEndAmount(billingPeriod),
	);

	if (needlePercent === null) {
		return null;
	}

	return { ...MODULE_STYLES.hoverNeedle, left: `${needlePercent}%` };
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
				fields: 'code,name,amount,currency,interval,beneficiaries_max',
				filter: { code: { _in: PLAN_CODES } },
				sort: 'amount',
			},
		}),
		directusApi.get('/subscriptions/mine'),
	]);

	examplesPlans.value = plansResponse.data.data;

	// Each slider starts at its period's cheapest plan, sorted by amount first.
	if (!isLoaded.value) {
		for (const billingPeriod of BILLING_PERIODS) {
			const cheapestPlan = filterPeriodPlans(
				examplesPlans.value,
				billingPeriod,
			)[0];

			if (cheapestPlan !== undefined) {
				billingChoice.value.periodAmounts[billingPeriod]
					= String(readPlanCents(cheapestPlan) / 100);
			}
		}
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
				`No plan is unlocked at ${JSON.stringify(touchedAmountText.value)}`,
			);
		}

		// The plan's price plus the extra, charged as one subscription amount.
		const checkoutAnswer = await postCheckout({
			plan: amountPick.value.pickedPlan.code,
			provider: providerName,
			...amountPick.value.extraCents === 0
				? {}
				: { custom_amount: normalizeCustomAmount(touchedAmountText.value) },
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

onMounted(() => {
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
              isHoveredCard(planCard)
                ? MODULE_STYLES.hoveredCard
                : {},
            ]"
            :data-plan="planCard.cardName"
            :data-unlocked="isUnlockedCard(planCard)"
            :data-picked="isPickedCard(planCard)"
            :data-hovered="isHoveredCard(planCard)"
            @mouseenter="hoveredPlan = readTouchedPlan(planCard)"
            @mouseleave="hoveredPlan = null"
          >
            <p
              v-for="billingPeriod in BILLING_PERIODS"
              :key="billingPeriod"
              class="examples-line"
              :style="MODULE_STYLES.cardTitle"
            >
              <template v-if="planCard.periodPlans[billingPeriod] !== undefined">
                {{ composePlanLine(planCard.periodPlans[billingPeriod]) }}
              </template>
            </p>
            <div :style="MODULE_STYLES.actionRow">
              <template
                v-for="billingPeriod in BILLING_PERIODS"
                :key="billingPeriod"
              >
                <v-button
                  v-if="planCard.periodPlans[billingPeriod] !== undefined"
                  small
                  :secondary="!isPickedCard(planCard)
                    || billingChoice.touchedPeriod !== billingPeriod"
                  :data-period="billingPeriod"
                  @mouseenter="hoveredPlan
                    = planCard.periodPlans[billingPeriod] ?? null"
                  @mouseleave="hoveredPlan = readTouchedPlan(planCard)"
                  @click="clickPeriodButton(
                    planCard.periodPlans[billingPeriod] as ExamplesPlan,
                  )"
                >
                  {{ PERIOD_LABELS[billingPeriod] }}
                </v-button>
              </template>
            </div>
          </div>
        </div>
        <div
          class="examples-amount"
          :style="MODULE_STYLES.cardBox"
        >
          <div
            v-for="billingPeriod in BILLING_PERIODS"
            :key="billingPeriod"
            :style="MODULE_STYLES.amountRow"
          >
            <span :style="MODULE_STYLES.periodLabel">
              {{ PERIOD_LABELS[billingPeriod] }}
            </span>
            <div :style="MODULE_STYLES.sliderCell">
              <v-slider
                class="examples-slider"
                :data-period="billingPeriod"
                :model-value="readNeedleAmount(billingPeriod)"
                :min="0"
                :max="readPeriodEndAmount(billingPeriod)"
                :step="1"
                @update:model-value="(slidAmount: number) => typePeriodAmount(
                  billingPeriod,
                  String(slidAmount),
                )"
              />
              <div
                v-if="readHoverNeedleStyle(billingPeriod) !== null"
                class="examples-hover-needle"
                :data-period="billingPeriod"
                :data-amount="readPlanCents(hoveredPlan as ExamplesPlan) / 100"
                :style="readHoverNeedleStyle(billingPeriod) ?? undefined"
              />
            </div>
            <div :style="MODULE_STYLES.amountInput">
              <v-input
                :model-value="billingChoice.periodAmounts[billingPeriod]"
                :aria-label="`${PERIOD_LABELS[billingPeriod]} amount`"
                inputmode="decimal"
                small
                @update:model-value="(typedAmount: string) => typePeriodAmount(
                  billingPeriod,
                  typedAmount,
                )"
              >
                <template #append>
                  {{ amountCurrency }}/{{ PERIOD_UNITS[billingPeriod] }}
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

