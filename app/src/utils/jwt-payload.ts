import { decode } from 'base-64';

export function jwtPayload(token: string): any {
	const payloadBase64 = token.split('.')[1];

	if (!payloadBase64) throw new Error('Invalid JWT token');

	const payloadBase64Clean = payloadBase64
		.replaceAll('-', '+')
		.replaceAll('_', '/');

	// `decode` gives a character per byte, the payload is UTF-8
	const payloadDecoded = new TextDecoder().decode(
		Uint8Array.from(
			decode(payloadBase64Clean),
			(byteCharacter) => byteCharacter.charCodeAt(0),
		),
	);

	const payloadObject = JSON.parse(payloadDecoded);

	return payloadObject;
}
