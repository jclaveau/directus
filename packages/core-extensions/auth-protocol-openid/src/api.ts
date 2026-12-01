import {
	defineAuthProtocol,
	defineBundleApi,
} from '@directus/extensions-sdk/scalabus';
import { createOpenIDAuthConfig } from './openid-protocol.js';

export default defineBundleApi([
	defineAuthProtocol('openid', createOpenIDAuthConfig),
]);
