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
				// TODO(#777): a SAML identity proves its user again too
				if (flowPurpose === 'reauthenticate') {
					return undefined;
				}

				return createSamlAuthRouter(context, providerName, flowPurpose);
			},
		};
	}),
]);
