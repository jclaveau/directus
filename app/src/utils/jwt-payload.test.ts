import { test, expect } from 'vitest';

import { jwtPayload } from '@/utils/jwt-payload';

test('Returns payload as JSON object from JWT', () => {
	const token =
		'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';

	const payload = jwtPayload(token);

	expect(payload).toEqual({
		sub: '1234567890',
		name: 'John Doe',
		iat: 1516239022,
	});
});

test('Reads a payload whose base64 holds several url-safe characters', () => {
	// base64 of the payload: eyJhIjoiPz8/Pj4+Pz8/Pj4+In0=
	expect(jwtPayload('e30.eyJhIjoiPz8_Pj4-Pz8_Pj4-In0.signature'))
		.toEqual({ a: '???>>>???>>>' });
});

test('Reads a payload holding non-ASCII characters', () => {
	// {"a":"Société"}
	expect(jwtPayload('e30.eyJhIjoiU29jacOpdMOpIn0.signature'))
		.toEqual({ a: 'Société' });
});
