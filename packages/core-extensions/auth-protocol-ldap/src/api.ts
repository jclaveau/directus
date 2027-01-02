import {
	defineAuthProtocol,
	defineBundleApi,
} from '@directus/extensions-sdk/scalabus';
import { createLdapProtocol } from './ldap-protocol.js';

export default defineBundleApi([
	defineAuthProtocol('ldap', createLdapProtocol),
]);
