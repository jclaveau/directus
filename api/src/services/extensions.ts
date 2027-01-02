import { useEnv } from '@directus/env';
import {
	ForbiddenError,
	InvalidPayloadError,
	LimitExceededError,
	ServiceUnavailableError,
	UnprocessableContentError,
} from '@directus/errors';
import type {
	AbstractServiceOptions,
	Accountability,
	ActionEventParams,
	ApiOutput,
	BundleExtension,
	DeepPartial,
	ExtensionManager,
	ExtensionSettings,
	SchemaOverview,
} from '@directus/types';
import { describe, type DescribeOptions } from '@directus/extensions-registry';
import { isObject, oneLine } from '@directus/utils';
import type { Knex } from 'knex';
import getDatabase from '../database/index.js';
import { getExtensionManager } from '../extensions/index.js';
import { useLogger } from '../logger/index.js';
import { markParsedFilter } from '../utils/parse-filter.js';
import { transactionHoldingActions } from '../utils/transaction-holding-actions.js';
import { isPlainPathSegment } from './files/lib/disk-name.js';
import { emitActionEvents, ItemsService } from './items.js';

export class ExtensionReadError extends Error {
	originalError: unknown;
	constructor(originalError: unknown) {
		super();
		this.originalError = originalError;
	}
}

/**
 * An uninstall removes `.registry/<folder>`, so a folder such as `../uploads`
 * would remove a folder outside it. `\` separates folders on Windows.
 */
function assertPlainExtensionFolderName(folder: unknown) {
	if (
		typeof folder === 'string'
		&& !/[/\\]/.test(folder)
		&& isPlainPathSegment(folder)
	) {
		return;
	}

	throw new InvalidPayloadError({
		reason: `Extension folder ${JSON.stringify(folder)}`
			+ ' must be one folder name',
	});
}

export class ExtensionsService {
	knex: Knex;
	accountability: Accountability | null;
	schema: SchemaOverview;
	extensionsItemService: ItemsService<ExtensionSettings>;
	extensionsManager: ExtensionManager;

	constructor(options: AbstractServiceOptions) {
		this.knex = options.knex || getDatabase();
		this.schema = options.schema;
		this.accountability = options.accountability || null;
		this.extensionsManager = getExtensionManager();

		this.extensionsItemService = new ItemsService('directus_extensions', {
			knex: this.knex,
			schema: this.schema,
			accountability: this.accountability,
		});
	}

	private async preInstall(extensionId: string, versionId: string) {
		const env = useEnv();

		const describeOptions: DescribeOptions = {};

		if (env['MARKETPLACE_REGISTRY'] !== undefined) {
			describeOptions.registry = env['MARKETPLACE_REGISTRY'];
		}

		const extension = await describe(extensionId, describeOptions);
		const version = extension.data.versions.find((version) => version.id === versionId);

		if (!version) {
			throw new ForbiddenError();
		}

		const limit = env['EXTENSIONS_LIMIT'] || null;

		if (limit !== null) {
			const currentlyInstalledCount = this.extensionsManager.extensions.length;

			/**
			 * Bundle extensions should be counted as the number of nested entries rather than a single
			 * extension to avoid a vulnerability where you can get around the technical limit by bundling
			 * all extensions you want
			 */
			const points = version.bundled.length ?? 1;

			const afterInstallCount = currentlyInstalledCount + points;

			if (afterInstallCount >= limit) {
				throw new LimitExceededError({ category: 'Extensions' });
			}
		}

		return { extension, version };
	}

	async install(extensionId: string, versionId: string) { // bb-out-of-scope: #627 extension reloads
		const { extension, version } = await this.preInstall(extensionId, versionId);

		await this.extensionsItemService.createOne({
			id: extensionId,
			enabled: true,
			folder: versionId,
			source: 'registry',
			bundle: null,
		});

		if (extension.data.type === 'bundle' && version.bundled.length > 0) {
			await this.extensionsItemService.createMany(
				version.bundled.map((entry) => ({
					enabled: true,
					folder: entry.name,
					source: 'registry',
					bundle: extensionId,
				})),
			);
		}

		await this.extensionsManager.install(versionId);
	}

	async uninstall(id: string) { // bb-out-of-scope: #627 extension reloads
		const settings = await this.extensionsItemService.readOne(id);

		if (settings.source !== 'registry') {
			throw new InvalidPayloadError({
				reason: 'Cannot uninstall extensions that were not installed via marketplace',
			});
		}

		if (settings.bundle !== null) {
			throw new InvalidPayloadError({
				reason: 'Cannot uninstall sub extensions of bundles separately',
			});
		}

		assertPlainExtensionFolderName(settings.folder);

		await this.deleteOne(id);
		await this.extensionsManager.uninstall(settings.folder);
	}

	async reinstall(id: string) { // bb-out-of-scope: #627 extension reloads
		const settings = await this.extensionsItemService.readOne(id);

		if (settings.source !== 'registry') {
			throw new InvalidPayloadError({
				reason: 'Cannot reinstall extensions that were not installed via marketplace',
			});
		}

		if (settings.bundle !== null) {
			throw new InvalidPayloadError({
				reason: 'Cannot reinstall sub extensions of bundles separately',
			});
		}

		const extensionId = settings.id;
		const versionId = settings.folder;

		await this.preInstall(extensionId, versionId);
		await this.extensionsManager.install(versionId);
	}

	async readAll() {
		const settings = await this.extensionsItemService.readByQuery({ limit: -1 });

		const regular = settings.filter(({ bundle }) => bundle === null);
		const bundled = settings.filter(({ bundle }) => bundle !== null);

		const output: ApiOutput[] = [];

		for (const meta of regular) {
			output.push({
				id: meta.id,
				bundle: meta.bundle,
				meta: meta,
				schema: this.extensionsManager.getExtension(meta.source, meta.folder) ?? null,
			});
		}

		for (const meta of bundled) {
			const parentBundle = output.find((ext) => ext.id === meta.bundle);

			if (!parentBundle) continue;

			const parentSchema = parentBundle.schema as BundleExtension | null;

			const schema = parentSchema?.entries.find(
				(entry) => entry.name === meta.folder,
			) ?? null;

			// The app reads the app entries of a code bundle from its chunk.
			if (!schema && parentSchema?.entriesFrom !== 'code') {
				continue;
			}

			output.push({
				id: meta.id,
				bundle: meta.bundle,
				meta: meta,
				schema: schema,
			});
		}

		return output;
	}

	async readOne(id: string): Promise<ApiOutput> {
		const meta = await this.extensionsItemService.readOne(id);
		const schema = this.extensionsManager.getExtension(meta.source, meta.folder) ?? null;

		return {
			id: meta.id,
			bundle: meta.bundle,
			schema,
			meta,
		};
	}

	async updateOne(id: string, data: DeepPartial<ApiOutput>) {
		if (!isObject(data.meta)) {
			throw new InvalidPayloadError({ reason: `"meta" is required` });
		}

		const updatedMeta = data.meta;

		const placementKeys = ['folder', 'source', 'bundle'] as const;

		if (placementKeys.some((placementKey) => placementKey in updatedMeta)) {
			const storedMeta = await this.extensionsItemService.readOne(id);
			const placedMeta = { ...storedMeta, ...updatedMeta };

			// A folder the row already holds, such as `@acme/chart`, adds no path.
			if (placedMeta.folder !== storedMeta.folder) {
				assertPlainExtensionFolderName(placedMeta.folder);
			}

			const hasMovedPlacement = placementKeys.some(
				(placementKey) => placedMeta[placementKey] !== storedMeta[placementKey],
			);

			// Two rows on one folder: either uninstall removes the other's files.
			const [folderHolder] = hasMovedPlacement
				? await this.extensionsItemService.readByQuery({
					fields: ['id'],
					// A folder is data: a folder `$NOW` is compared as the text.
					filter: markParsedFilter({
						id: { _neq: id },
						source: { _eq: placedMeta.source },
						bundle: placedMeta.bundle === null
							? { _null: true }
							: { _eq: placedMeta.bundle },
						folder: { _eq: placedMeta.folder },
					}),
					limit: 1,
				})
				: [];

			if (folderHolder) {
				throw new InvalidPayloadError({
					reason: `Extension folder ${JSON.stringify(placedMeta.folder)}`
						+ ' is already held by another extension',
				});
			}
		}

		const heldActionEvents: ActionEventParams[] = [];

		const result = await transactionHoldingActions(
			this.knex,
			heldActionEvents,
			async (trx) => {
				const service = new ExtensionsService({
					knex: trx,
					accountability: this.accountability,
					schema: this.schema,
				});

				await service.extensionsItemService.updateOne(id, updatedMeta, {
					bypassEmitAction: (actionEvent) => {
						heldActionEvents.push(actionEvent);
					},
				});

				let extension;

				try {
					extension = await service.readOne(id);
				}
				catch (error) {
					throw new ExtensionReadError(error);
				}

				if ('enabled' in updatedMeta) { // bb-out-of-scope: #627 extension reloads
					await service.checkBundleAndSyncStatus(trx, id, extension);
				}

				return extension;
			},
		);

		await emitActionEvents(heldActionEvents, {});

		const reloadOutcome = await this.extensionsManager.reload().then(
			() => ({ hasFailed: false, failure: undefined }),
			(failure: unknown) => ({ hasFailed: true, failure }),
		);

		if (reloadOutcome.hasFailed) { // bb-out-of-scope: #627 extension reloads
			useLogger().error(
				reloadOutcome.failure,
				'Failed to reload the extensions after an extension update',
			);
		}

		// The settings are saved either way: a bus that fails is logged, not
		// answered in place of the reload's outcome.
		try {
			await this.extensionsManager.broadcastReloadNotification();
		}
		catch (broadcastFailure) {
			useLogger().error(
				broadcastFailure,
				'Failed to tell the other processes to reload the extensions',
			);
		}

		if (reloadOutcome.hasFailed) { // bb-out-of-scope: #627 extension reloads

			throw new ServiceUnavailableError({
				service: 'extensions',
				reason: oneLine`
					The extension settings were saved,
					but reloading the extensions failed
				`,
			});
		}

		return result;
	}

	/**
	 * Updates the row of an entry of a bundle declaring its entries in code,
	 * creating it first: an app entry has no row until an admin toggles it.
	 */
	async updateEntry(
		bundleId: string,
		entryName: string,
		data: DeepPartial<ApiOutput>,
	) {
		assertPlainExtensionFolderName(entryName);

		const bundle = await this.readOne(bundleId);

		if ((bundle.schema as BundleExtension | null)?.entriesFrom !== 'code') {
			throw new InvalidPayloadError({
				reason: `Extension ${JSON.stringify(bundleId)}`
					+ ' is not a bundle declaring its entries in code',
			});
		}

		if (!isObject(data.meta)) {
			throw new InvalidPayloadError({ reason: `"meta" is required` });
		}

		const [entryRow] = await this.extensionsItemService.readByQuery({
			// An entry name is data: an entry `$NOW` is compared as the text.
			filter: markParsedFilter({
				bundle: { _eq: bundleId },
				folder: { _eq: entryName },
			}),
			limit: 1,
		});

		const entryId = entryRow?.id
			?? (await this.extensionsItemService.createOne({
				enabled: bundle.meta.enabled,
				source: bundle.meta.source,
				bundle: bundleId,
				folder: entryName,
			})) as string;

		return this.updateOne(entryId, data);
	}

	async deleteOne(id: string) {
		await this.extensionsItemService.deleteOne(id);
		await this.extensionsItemService.deleteByQuery({ filter: { bundle: { _eq: id } } });
	}

	/**
	 * Sync a bundles enabled status
	 *  - If the extension or extensions parent is not a bundle changes are skipped
	 *  - If a bundles status is toggled, all children are set to that status
	 *  - If an entries status is toggled, then if the:
	 *    - Parent bundle is non-partial throws UnprocessableContentError
	 *    - Entry status change resulted in all children being disabled then the parent bundle is disabled
	 *    - Entry status change resulted in at least one child being enabled then the parent bundle is enabled
	 */
	private async checkBundleAndSyncStatus(trx: Knex, extensionId: string, extension: ApiOutput) {
		if (extension.bundle === null && extension.schema?.type === 'bundle') {
			// If extension is the parent bundle, set it and all nested extensions to enabled
			await trx('directus_extensions')
				.update({ enabled: extension.meta.enabled })
				.where({ bundle: extensionId })
				.orWhere({ id: extensionId });

			return;
		}

		const parentId = extension.bundle ?? extension.meta.bundle;

		if (!parentId) return;

		const parent = await this.readOne(parentId);

		if (parent.schema?.type !== 'bundle') {
			return;
		}

		if (parent.schema.partial === false) {
			throw new UnprocessableContentError({
				reason: 'Unable to toggle status of an entry for a bundle marked as non partial',
			});
		}

		// The server cannot count the app entries of a code bundle without a row.
		if (parent.schema.entriesFrom === 'code') {
			return;
		}

		const hasEnabledChildren = !!(await trx('directus_extensions')
			.where({ bundle: parentId })
			.where({ enabled: true })
			.first());

		if (hasEnabledChildren) {
			await trx('directus_extensions').update({ enabled: true }).where({ id: parentId });
		} else {
			await trx('directus_extensions').update({ enabled: false }).where({ id: parentId });
		}
	}
}
