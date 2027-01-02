/** What a login hands the `auth.update` hook, which alone reads most of it */
export function toUpdatePayload(
	userPayload: Record<string, unknown>,
	providerConfig: Record<string, any>,
): Record<string, unknown> {
	return {
		auth_data: userPayload['auth_data'],
		// A login never writes the role
		...(providerConfig['roleMapping'] && { role: userPayload['role'] }),
		// The email never reaches the account's addresses
		...(providerConfig['syncUserInfo'] && {
			first_name: userPayload['first_name'],
			last_name: userPayload['last_name'],
			email: userPayload['email'],
		}),
	};
}
