import {
	defineAuthProtocol,
	defineBundleApi,
} from '@directus/extensions-sdk/scalabus';
import { createSamlAuthProtocol } from './saml-auth-protocol.js';
import { createSamlAuthRouter } from './saml-auth-router.js';

export default defineBundleApi([
	defineAuthProtocol('saml', (context) => {
		return {
			protocolClass: createSamlAuthProtocol(context),
			createRouter: (providerName, flowPurpose) => {
				return createSamlAuthRouter(context, providerName, flowPurpose);
			},
		};
	}),
]);
