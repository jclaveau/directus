import { InvalidPayloadError } from '@directus/errors';

/** What a `conceal` field reads as, an export of it included */
export const MASKED_SECRET = '**********';

export const USER_SECRET_FIELDS = ['password', 'token', 'tfa_secret'];

/**
 * 247 C: a mask sent back is no value to hash or store.
 *
 * @throws InvalidPayloadError naming the first field holding one
 */
export function refuseMaskedSecrets(
	sentRows: object[],
	secretFields: string[],
): void {
	for (const sentRow of sentRows) {
		const maskedField = secretFields.find((secretField) => {
			return (sentRow as Record<string, unknown>)[secretField] === MASKED_SECRET;
		});

		if (maskedField !== undefined) {
			throw new InvalidPayloadError({
				reason: `${JSON.stringify(maskedField)} holds the mask of a secret, not`
					+ ' its value: leave it out',
			});
		}
	}
}
