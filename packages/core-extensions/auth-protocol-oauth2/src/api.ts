import {
	defineAuthProtocol,
	defineBundleApi,
} from '@directus/extensions-sdk/scalabus';
import { createOAuth2AuthProtocol } from './oauth2-protocol.js';

export default defineBundleApi([
	defineAuthProtocol('oauth2', createOAuth2AuthProtocol),
]);
