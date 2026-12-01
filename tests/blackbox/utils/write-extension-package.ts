import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CORE_EXTENSIONS_DIRECTORY = fileURLToPath(
	new URL('../../../packages/core-extensions/', import.meta.url),
);

/**
 * Point 50 A: oauth2, openid, ldap and saml are bundles. The shared
 * environment logs in with saml, so an instance loads them unless a scenario
 * leaves them out.
 */
const PROTOCOL_BUNDLE_FOLDERS: Record<string, string> = Object.fromEntries(
	['ldap', 'oauth2', 'openid', 'saml'].map((protocolName) => {
		return [
			`@scalabus/auth-protocol-${protocolName}`,
			join(CORE_EXTENSIONS_DIRECTORY, `auth-protocol-${protocolName}`),
		];
	}),
);

/**
 * Writes into `directory` a package.json whose dependencies are the extensions
 * of `extensionFolders` (package name to its folder), each symlinked under
 * `node_modules`, for an instance pointed at it by PACKAGE_FILE_LOCATION. The
 * protocol bundles come along unless `withProtocolBundles` is false: with no
 * extension given, that instance then loads none.
 */
export async function writeExtensionPackage(
	directory: string,
	extensionFolders: Record<string, string> = {},
	{ withProtocolBundles = true }: { withProtocolBundles?: boolean } = {},
): Promise<void> {
	const linkedFolders = withProtocolBundles
		? { ...PROTOCOL_BUNDLE_FOLDERS, ...extensionFolders }
		: extensionFolders;

	await writeFile(
		join(directory, 'package.json'),
		JSON.stringify({
			name: 'blackbox-instance',
			private: true,
			dependencies: Object.fromEntries(
				Object.keys(linkedFolders).map((packageName) => {
					return [packageName, '*'];
				}),
			),
		}),
	);

	await mkdir(join(directory, 'node_modules'), { recursive: true });

	for (const [packageName, extensionFolder] of Object.entries(linkedFolders)) {
		const packageLink = join(directory, 'node_modules', packageName);

		// A scoped name links one folder deeper: `node_modules/@scope/name`.
		await mkdir(dirname(packageLink), { recursive: true });
		await symlink(extensionFolder, packageLink);
	}
}
