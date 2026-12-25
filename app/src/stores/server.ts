import api, { replaceQueue } from '@/api';
import { AUTH_SSO_PROTOCOLS } from '@/constants';
import { AuthProvider } from '@/types/login';
import formatTitle from '@directus/format-title';
import { acceptHMRUpdate, defineStore } from 'pinia';
import { computed, reactive } from 'vue';

export type Info = {
	/** The address the instance's mails come from */
	supportAddress?: string | null;
	/** False: the api refuses a user's delete of an identity */
	userIdentityDeleteAllowed?: boolean;
	project: null | {
		project_name: string | null;
		project_descriptor: string | null;
		project_logo: string | null;
		project_color: string | null;
		default_language: string | null;
		default_appearance: 'light' | 'dark' | 'auto';
		default_theme_light: string | null;
		default_theme_dark: string | null;
		theme_light_overrides: Record<string, unknown> | null;
		theme_dark_overrides: Record<string, unknown> | null;
		public_foreground: string | null;
		public_background: { id: string; type: string } | null;
		public_favicon: string | null;
		public_note: string | null;
		custom_css: string | null;
		public_registration: boolean | null;
		public_registration_verify_email: boolean | null;
	};
	rateLimit?:
		| false
		| {
				points: number;
				duration: number;
		  };
	rateLimitGlobal?:
		| false
		| {
				points: number;
				duration: number;
		  };
	queryLimit?: {
		default: number;
		max: number;
	};
	websocket?:
		| false
		| {
				logs?:
					| false
					| {
							allowedLogLevels: Record<string, number>;
					  };
				rest?:
					| false
					| {
							authentication: string;
							path: string;
					  };
				graphql?:
					| false
					| {
							authentication: string;
							path: string;
					  };
				heartbeat?: boolean | number;
		  };
	version?: string;
	extensions?: {
		limit: number | null;
		marketplace: boolean;
	};
	uploads?: {
		chunkSize: number;
	};
};

export type Auth = {
	providers: AuthProvider[];
};

export const useServerStore = defineStore('serverStore', () => {
	const info = reactive<Info>({
		supportAddress: undefined,
		userIdentityDeleteAllowed: undefined,
		project: null,
		extensions: undefined,
		rateLimit: undefined,
		queryLimit: undefined,
		websocket: undefined,
		uploads: undefined,
	});

	const auth = reactive<Auth>({
		providers: [],
	});

	const providerOptions = computed(() => {
		return auth.providers
			.filter((provider) => !AUTH_SSO_PROTOCOLS.includes(provider.protocol))
			.map((provider) => {
				return {
					text: formatTitle(provider.name),
					value: provider.name,
					protocol: provider.protocol,
				};
			});
	});

	const hydrate = async () => {
		const [serverInfoResponse, authResponse] = await Promise.all([
			api.get(`/server/info`),
			api.get('/auth?sessionOnly'),
		]);

		info.supportAddress = serverInfoResponse.data.data?.supportAddress;

		info.userIdentityDeleteAllowed
			= serverInfoResponse.data.data?.userIdentityDeleteAllowed;

		info.project = serverInfoResponse.data.data?.project;
		info.queryLimit = serverInfoResponse.data.data?.queryLimit;
		info.extensions = serverInfoResponse.data.data?.extensions;
		info.websocket = serverInfoResponse.data.data?.websocket;
		info.version = serverInfoResponse.data.data?.version;
		info.uploads = serverInfoResponse.data.data?.uploads;

		auth.providers = authResponse.data.data;

		if (serverInfoResponse.data.data?.rateLimit !== undefined) {
			if (serverInfoResponse.data.data?.rateLimit === false) {
				await replaceQueue();
			} else {
				const { duration, points } = serverInfoResponse.data.data.rateLimit;
				const intervalCap = 1;
				/** Interval for 1 point */
				const interval = Math.ceil((duration * 1000) / points);
				await replaceQueue({ intervalCap, interval });
			}
		}
	};

	const dehydrate = () => {
		info.project = null;

		auth.providers = [];
	};

	return { info, auth, providerOptions, hydrate, dehydrate };
});

if (import.meta.hot) {
	import.meta.hot.accept(acceptHMRUpdate(useServerStore, import.meta.hot));
}
