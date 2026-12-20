import { getAuthEndpoint } from '../rest/utils/get-auth-endpoint.js';
import type { DirectusClient } from '../types/client.js';
import { getRequestUrl } from '../utils/get-request-url.js';
import { isDirectusError } from '../utils/is-directus-error.js';
import { isFetchResponse } from '../utils/is-response.js';
import { request } from '../utils/request.js';
import type {
	AuthenticationClient,
	AuthenticationConfig,
	AuthenticationData,
	AuthenticationMode,
	LDAPLoginPayload,
	LocalLoginPayload,
	LoginOptions,
	LoginPayload,
	LogoutOptions,
	RefreshOptions,
} from './types.js';
import { memoryStorage } from './utils/memory-storage.js';

const defaultConfigValues: AuthenticationConfig = {
	msRefreshBeforeExpires: 30000, // 30 seconds
	autoRefresh: true,
};

/**
 * setTimeout breaks with numbers bigger than 32bits.
 * This ensures that we don't try refreshing for tokens that last > 24 days.
 * Ref #4054
 */
const MAX_INT32 = 2 ** 31 - 1;

const isSessionRefusedError = (refreshError: unknown) => {
	if (typeof refreshError !== 'object' || refreshError === null) {
		return false;
	}

	if (!('response' in refreshError)) {
		return false;
	}

	const { response: errorResponse } = refreshError;

	if (!isFetchResponse(errorResponse)) {
		return false;
	}

	// 408 and 429 mean "try later", like a 5xx: they say nothing about the session
	if (errorResponse.status === 408 || errorResponse.status === 429) {
		return false;
	}

	// A proxy page (404 ingress, basic-auth 401) is no Directus refusal
	if (!isDirectusError(refreshError)) {
		return false;
	}

	return errorResponse.status >= 400 && errorResponse.status < 500;
};

/**
 * Creates a client to authenticate with Directus.
 *
 * @param mode AuthenticationMode
 * @param config The optional configuration.
 *
 * @returns A Directus authentication client.
 */
export const authentication = (mode: AuthenticationMode = 'cookie', config: Partial<AuthenticationConfig> = {}) => {
	return <Schema>(client: DirectusClient<Schema>): AuthenticationClient<Schema> => {
		const authConfig = { ...defaultConfigValues, ...config };
		let refreshPromise: Promise<AuthenticationData> | null = null;
		let refreshTimeout: ReturnType<typeof setTimeout> | null = null;
		const storage = authConfig.storage ?? memoryStorage();

		const resetStorage = async () =>
			storage.set({ access_token: null, refresh_token: null, expires: null, expires_at: null });

		const activeRefresh = async () => {
			const awaitedRefresh = refreshPromise;

			try {
				await awaitedRefresh;
			} finally {
				// A refresh started meanwhile is still the one login() must wait for
				if (refreshPromise === awaitedRefresh) {
					refreshPromise = null;
				}
			}
		};

		const refreshIfExpired = async () => {
			const authData = await storage.get();

			if (refreshPromise || !authData?.expires_at) {
				return activeRefresh();
			}

			if (authData.expires_at < new Date().getTime() + authConfig.msRefreshBeforeExpires) {
				refresh().catch((_err) => {
					/* throw err; */
				});
			}

			return activeRefresh();
		};

		const setCredentials = async (data: AuthenticationData) => {
			const expires = data.expires ?? 0;
			data.expires_at = new Date().getTime() + expires;
			await storage.set(data);

			if (authConfig.autoRefresh && expires > authConfig.msRefreshBeforeExpires && expires < MAX_INT32) {
				if (refreshTimeout) clearTimeout(refreshTimeout);

				refreshTimeout = setTimeout(() => {
					refreshTimeout = null;

					refresh().catch((_err) => {
						/* throw err; */
					});
				}, expires - authConfig.msRefreshBeforeExpires);
			}
		};

		const refresh = async (options: Omit<RefreshOptions, 'refresh_token'> = {}) => {
			// One /auth/refresh at a time: a second one would rotate the session
			// under the first, and login() would have two to wait for
			if (refreshPromise) {
				return refreshPromise;
			}

			const awaitRefresh = async () => {
				const authData = await storage.get();

				const fetchOptions: RequestInit = {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
					},
				};

				if ('credentials' in authConfig) {
					fetchOptions.credentials = authConfig.credentials;
				}

				const body: Record<string, string> = { mode: options.mode ?? mode };

				if (mode === 'json' && authData?.refresh_token) {
					body['refresh_token'] = authData.refresh_token;
				}

				fetchOptions.body = JSON.stringify(body);

				const requestUrl = getRequestUrl(client.url, '/auth/refresh');

				try {
					const refreshedAuthData = await request<AuthenticationData>(
						requestUrl.toString(),
						fetchOptions,
						client.globals.fetch,
					);

					await setCredentials(refreshedAuthData);
					return refreshedAuthData;
				}
				catch (refreshError) {
					// A network error or a 5xx says nothing about the session: keep it
					if (isSessionRefusedError(refreshError)) {
						const storedAuthData = await storage.get();

						// A concurrent refresh or login may have stored a newer session; in
						// session mode no access_token is stored, expires_at tells them apart.
						// Not atomic: a session stored between this get and the reset is lost
						const isReadSessionStillStored =
							storedAuthData?.access_token === authData?.access_token
							&& storedAuthData?.expires_at === authData?.expires_at;

						if (isReadSessionStillStored) {
							await resetStorage();
							// Not awaited: its logout may getToken(), which awaits this refresh
							authConfig.onSessionRefused?.(refreshError);
						}
					}

					throw refreshError;
				}
			};

			const pendingRefresh = awaitRefresh();
			refreshPromise = pendingRefresh;

			// A settled refresh left in place would be the next refresh()'s answer,
			// so that call would send no refresh of its own
			const clearSettledRefresh = () => {
				if (refreshPromise === pendingRefresh) {
					refreshPromise = null;
				}
			};

			pendingRefresh.then(clearSettledRefresh, clearSettledRefresh);

			return pendingRefresh;
		};

		function login(payload: LocalLoginPayload, options?: LoginOptions): Promise<AuthenticationData>;
		function login(payload: LDAPLoginPayload, options?: LoginOptions): Promise<AuthenticationData>;
		async function login(payload: LoginPayload, options: LoginOptions = {}) {
			// A refresh in flight would store its session over this login's
			// A refresh fetch that never answers holds the login, as it holds logout()
			await refreshPromise?.catch(() => {});

			// A timer refresh sent during the login fetch would store its session over it
			if (refreshTimeout) {
				clearTimeout(refreshTimeout);
				refreshTimeout = null;
			}

			await resetStorage();

			const authData: Record<string, string> = payload;
			if ('otp' in options) authData['otp'] = options.otp;
			authData['mode'] = options.mode ?? mode;

			const path = getAuthEndpoint(options.provider);
			const requestUrl = getRequestUrl(client.url, path);

			const fetchOptions: RequestInit = {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
				},
				body: JSON.stringify(authData),
			};

			if ('credentials' in authConfig) {
				fetchOptions.credentials = authConfig.credentials;
			}

			const data = await request<AuthenticationData>(requestUrl.toString(), fetchOptions, client.globals.fetch);

			await setCredentials(data);
			return data;
		}

		return {
			refresh,
			login,
			async logout(options: Omit<LogoutOptions, 'refresh_token'> = {}) {
				// A refresh in flight rotates the session: log out the rotated one.
				// Its failure is its caller's to handle, the logout goes on.
				await refreshPromise?.catch(() => {});

				const authData = await storage.get();

				const fetchOptions: RequestInit = {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
					},
				};

				if ('credentials' in authConfig) {
					fetchOptions.credentials = authConfig.credentials;
				}

				const body: Record<string, string> = { mode: options.mode ?? mode };

				if (mode === 'json' && authData?.refresh_token) {
					body['refresh_token'] = authData.refresh_token;
				}

				fetchOptions.body = JSON.stringify(body);

				const requestUrl = getRequestUrl(client.url, '/auth/logout');
				await request(requestUrl.toString(), fetchOptions, client.globals.fetch);

				this.stopRefreshing();
				await resetStorage();
			},
			stopRefreshing() {
				if (refreshTimeout) {
					clearTimeout(refreshTimeout);
				}
			},
			async getToken() {
				await refreshIfExpired().catch(() => {
					/* fail gracefully */
				});

				const data = await storage.get();
				return data?.access_token ?? null;
			},
			async setToken(access_token: string | null) {
				return storage.set({
					access_token,
					refresh_token: null,
					expires: null,
					expires_at: null,
				});
			},
		};
	};
};
