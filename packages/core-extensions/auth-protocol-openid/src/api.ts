import {
	defineAuthProtocol,
	defineBundleApi,
} from '@directus/extensions-sdk/scalabus';
import { createOpenIDAuthProtocol } from './openid-protocol.js';

export default defineBundleApi([
	defineAuthProtocol('openid', createOpenIDAuthProtocol),
]);
