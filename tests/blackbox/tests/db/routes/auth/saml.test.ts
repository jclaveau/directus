import { getUrl } from '@common/config';
import vendors, { type Vendor } from '@common/get-dbs-to-test';
import { USER } from '@common/variables';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';

describe('/auth/login/saml', () => {
	const authCookies = {} as Record<Vendor, string>;

	describe('GET /', () => {
		describe('when incorrect credential is provided', () => {
			describe('returns no authenticated cookie', () => {
				it.each(vendors)('%s', async (vendor) => {
					// Action
					const loginPage = await request('http://127.0.0.1:8880')
						.get(`/simplesaml/module.php/core/authenticate.php?as=example-userpass`)
						.expect(302);

					const cookies = loginPage
						.get('Set-Cookie')!
						.map((cookie) => cookie.split(';')[0])
						.join(';');

					const AuthState = decodeURIComponent(String(loginPage.headers['location'])).split('AuthState=')[1];

					const response = await request('http://127.0.0.1:8880')
						.post(`/simplesaml/module.php/core/loginuserpass.php?`)
						.set('Cookie', cookies)
						.set('Content-Type', 'application/x-www-form-urlencoded')
						.send({
							username: 'user1',
							password: 'user2pass',
							AuthState,
						})
						.expect(200);

					authCookies[vendor] = response
						.get('Set-Cookie')!
						.map((cookie) => cookie.split(';')[0])
						.join(';');

					// Assert
					expect(authCookies[vendor]).toMatch(/PHPSESSIDIDP/);
					expect(authCookies[vendor]).not.toMatch(/SimpleSAMLAuthTokenIdp/);
				});
			});
		});

		describe('when correct credential is provided', () => {
			describe('returns authenticated cookie', () => {
				it.each(vendors)('%s', async (vendor) => {
					// Action
					const loginPage = await request('http://127.0.0.1:8880')
						.get(`/simplesaml/module.php/core/authenticate.php?as=example-userpass`)
						.expect(302);

					const cookies = loginPage
						.get('Set-Cookie')!
						.map((cookie) => cookie.split(';')[0])
						.join(';');

					const AuthState = decodeURIComponent(String(loginPage.headers['location'])).split('AuthState=')[1];

					const response = await request('http://127.0.0.1:8880')
						.post(`/simplesaml/module.php/core/loginuserpass.php?`)
						.set('Cookie', cookies)
						.set('Content-Type', 'application/x-www-form-urlencoded')
						.send({
							username: 'user1',
							password: 'user1pass',
							AuthState,
						})
						.expect(303);

					authCookies[vendor] = response
						.get('Set-Cookie')!
						.map((cookie) => cookie.split(';')[0])
						.join(';');

					// Assert
					expect(authCookies[vendor]).toMatch(/PHPSESSIDIDP/);
					expect(authCookies[vendor]).toMatch(/SimpleSAMLAuthTokenIdp/);
				});
			});
		});
	});

	describe('POST /acs', () => {
		// A SAML login never registers (point 31 B): the account of the IdP's
		// `user1`, whose `uid` is 1, holds its SAML identity before it logs in
		beforeAll(async () => {
			for (const vendor of vendors) {
				await request(getUrl(vendor))
					.post('/users')
					.send({ identities: [{ kind: 'saml', value: '1' }] })
					.set('Authorization', `Bearer ${USER.ADMIN.TOKEN}`)
					.expect(200);
			}
		});

		describe('when no redirect is provided', () => {
			describe('returns directus refresh token in JSON', () => {
				it.each(vendors)('%s', async (vendor) => {
					// Action
					const samlLogin = await request(getUrl(vendor)).get('/auth/login/saml').expect(302);
					const samlRedirectUrl = String(samlLogin.headers['location']).split('/simplesaml/');

					const authResponse = await request(samlRedirectUrl[0]!)
						.get(`/simplesaml/${samlRedirectUrl[1]}`)
						.set('Cookie', authCookies[vendor]);

					expect(authResponse.statusCode).toBe(200);

					const SAMLResponse = authResponse.text
						.split('<input type="hidden" name="SAMLResponse" value="')[1]
						?.split('" />')[0];

					const acsResponse = await request(getUrl(vendor))
						.post('/auth/login/saml/acs')
						.send({
							SAMLResponse,
						})
						.expect(200);

					// Assert
					expect(acsResponse.body.data).toEqual(
						expect.objectContaining({
							access_token: expect.any(String),
							expires: expect.any(Number),
							refresh_token: expect.any(String),
						}),
					);
				});
			});
		});

		describe('when redirect is provided', () => {
			describe('returns directus refresh token in cookie', () => {
				it.each(vendors)('%s', async (vendor) => {
					// Action
					const samlLogin = await request(getUrl(vendor))
						.get(`/auth/login/saml?redirect=${getUrl(vendor)}/admin/login?continue`)
						.expect(302);

					const samlRedirectUrl = String(samlLogin.headers['location']).split('/simplesaml/');

					const authResponse = await request(samlRedirectUrl[0]!)
						.get(`/simplesaml/${samlRedirectUrl[1]}`)
						.set('Cookie', authCookies[vendor]);

					expect(authResponse.statusCode).toBe(200);

					const SAMLResponse = authResponse.text
						.split('<input type="hidden" name="SAMLResponse" value="')[1]
						?.split('" />')[0];

					const RelayState = authResponse.text
						.split('<input type="hidden" name="RelayState" value="')[1]
						?.split('" />')[0];

					// Point 29.2 A: the redirect comes back from the start's flow cookie,
					// RelayState holding its nonce alone
					const flowCookie = samlLogin
						.get('Set-Cookie')!
						.find((cookie) => cookie.startsWith('saml.saml.login='))!
						.split(';')[0]!;

					const acsResponse = await request(getUrl(vendor))
						.post('/auth/login/saml/acs')
						.set('Cookie', flowCookie)
						.send({
							SAMLResponse,
							RelayState,
						})
						.expect(302);

					const cookies = acsResponse
						.get('Set-Cookie')!
						.map((cookie) => cookie.split(';')[0])
						.join(';');

					// Assert
					expect(cookies).toMatch(/directus_session_token/);
				});
			});

			describe('blocks unlisted redirect URLs', () => {
				it.each(vendors)('%s', async (vendor) => {
					// Action
					const samlLogin = await request(getUrl(vendor)).get(
						`/auth/login/saml?redirect=https://example.org/admin/login?continue`,
					);

					// Assert
					expect(samlLogin.statusCode).toBe(400);
				});
			});
		});
	});

	// Point 29.2 A: a link starts from the account's session, and the IdP's
	// answer comes back at the login's ACS with the start's flow cookie
	describe('GET /users/me/identities/saml', () => {
		it.each(vendors)('%s links the IdP user2 to its session', async (vendor) => {
			const linkEmail = `saml-link-${vendor}@example.com`;

			const createdUser = await request(getUrl(vendor))
				.post('/users')
				.send({
					emails: [{ address: linkEmail }],
					password: 'saml-link-pass',
				})
				.set('Authorization', `Bearer ${USER.ADMIN.TOKEN}`)
				.expect(200);

			const sessionLogin = await request(getUrl(vendor))
				.post('/auth/login/email')
				.send({ email: linkEmail, password: 'saml-link-pass', mode: 'session' })
				.expect(200);

			const sessionCookie = sessionLogin
				.get('Set-Cookie')!
				.find((cookie) => cookie.startsWith('directus_session_token='))!
				.split(';')[0]!;

			// 157 A: a link asks a session that proved its user
			await request(getUrl(vendor))
				.post('/auth/reauthenticate')
				.set('Cookie', sessionCookie)
				.send({ password: 'saml-link-pass' })
				.expect(204);

			const linkStart = await request(getUrl(vendor))
				.get('/users/me/identities/saml')
				.set('Cookie', sessionCookie)
				.expect(302);

			const flowCookie = linkStart
				.get('Set-Cookie')!
				.find((cookie) => cookie.startsWith('saml.saml.link='))!
				.split(';')[0]!;

			const idpLoginPage = await request('http://127.0.0.1:8880')
				.get(`/simplesaml/module.php/core/authenticate.php?as=example-userpass`)
				.expect(302);

			const idpCookies = idpLoginPage
				.get('Set-Cookie')!
				.map((cookie) => cookie.split(';')[0])
				.join(';');

			const AuthState = decodeURIComponent(String(idpLoginPage.headers['location']))
				.split('AuthState=')[1];

			const idpLogin = await request('http://127.0.0.1:8880')
				.post(`/simplesaml/module.php/core/loginuserpass.php?`)
				.set('Cookie', idpCookies)
				.set('Content-Type', 'application/x-www-form-urlencoded')
				.send({ username: 'user2', password: 'user2pass', AuthState })
				.expect(303);

			const idpSession = idpLogin
				.get('Set-Cookie')!
				.map((cookie) => cookie.split(';')[0])
				.join(';');

			const samlRedirectUrl = String(linkStart.headers['location'])
				.split('/simplesaml/');

			const authResponse = await request(samlRedirectUrl[0]!)
				.get(`/simplesaml/${samlRedirectUrl[1]}`)
				.set('Cookie', idpSession)
				.expect(200);

			const SAMLResponse = authResponse.text
				.split('<input type="hidden" name="SAMLResponse" value="')[1]
				?.split('" />')[0];

			const RelayState = authResponse.text
				.split('<input type="hidden" name="RelayState" value="')[1]
				?.split('" />')[0];

			await request(getUrl(vendor))
				.post('/auth/login/saml/acs')
				.set('Cookie', flowCookie)
				.send({ SAMLResponse, RelayState })
				.expect(200);

			const linkedUser = await request(getUrl(vendor))
				.get(`/users/${createdUser.body.data.id}`)
				.query({ fields: ['identities.kind', 'identities.value'] })
				.set('Authorization', `Bearer ${USER.ADMIN.TOKEN}`)
				.expect(200);

			expect(linkedUser.body.data.identities).toContainEqual({
				kind: 'saml',
				value: '2',
			});
		});
	});
});
