import { useEnv } from '@directus/env';
import type { SchemaOverview } from '@directus/types';
import type { Knex } from 'knex';
import getDatabase, {
	hasDatabaseConnection,
	isInstalled,
	validateDatabaseConnection,
} from '../../../database/index.js';
import { PASSWORD_IDENTITY_KIND } from '../../../auth/utils/user-identities.js';
import installDatabase from '../../../database/seeds/run.js';
import { useLogger } from '../../../logger/index.js';
import { AccessService } from '../../../services/access.js';
import { PoliciesService } from '../../../services/policies.js';
import { RolesService } from '../../../services/roles.js';
import { SettingsService } from '../../../services/settings.js';
import { UsersService } from '../../../services/users.js';
import { getSchema } from '../../../utils/get-schema.js';
import { migrateLatest } from '../../utils/migrate-latest.js';
import { defaultAdminPolicy, defaultAdminRole, defaultAdminUser } from '../../utils/defaults.js';

export default async function bootstrap({
	skipAdminInit,
	snapshot,
}: {
	skipAdminInit?: boolean;
	snapshot?: string;
}): Promise<void> {
	const logger = useLogger();

	logger.info('Initializing bootstrap...');

	const env = useEnv();

	const database = getDatabase();

	await waitForDatabase(database);

	if ((await isInstalled()) === false) {
		logger.info('Installing Directus system tables...');

		await installDatabase(database);

		logger.info('Running migrations...');
		await migrateLatest(database, snapshot);

		const schema = await getSchema();

		if (skipAdminInit == null) {
			await createDefaultAdmin(schema);
		} else {
			logger.info('Skipping creation of default Admin user and role...');
		}

		if (env['PROJECT_NAME']) {
			const settingsService = new SettingsService({ schema });
			await settingsService.upsertSingleton({ project_name: env['PROJECT_NAME'] });
		}
	} else {
		logger.info('Database already initialized, skipping install');
		logger.info('Running migrations...');
		await migrateLatest(database, snapshot);
	}

	await database.destroy();
	logger.info('Done');
	process.exit(0);
}

async function waitForDatabase(database: Knex) {
	const tries = 5;
	const secondsBetweenTries = 5;

	for (let i = 0; i < tries; i++) {
		if (await hasDatabaseConnection(database)) {
			return true;
		}

		await new Promise((resolve) => setTimeout(resolve, secondsBetweenTries * 1000));
	}

	// This will throw and exit the process if the database is not available
	await validateDatabaseConnection(database);

	return database;
}

async function createDefaultAdmin(schema: SchemaOverview) {
	const logger = useLogger();
	const env = useEnv();

	const { nanoid } = await import('nanoid');

	logger.info('Setting up first admin role...');
	const accessService = new AccessService({ schema });
	const policiesService = new PoliciesService({ schema });
	const rolesService = new RolesService({ schema });

	const role = await rolesService.createOne(defaultAdminRole);
	const policy = await policiesService.createOne(defaultAdminPolicy);

	await accessService.createOne({ policy, role });

	logger.info('Adding first admin user...');
	const usersService = new UsersService({ schema });

	let adminEmail = env['ADMIN_EMAIL'];

	if (!adminEmail) {
		logger.info('No admin email provided. Defaulting to "admin@example.com"');
		adminEmail = 'admin@example.com';
	}

	let adminPassword = env['ADMIN_PASSWORD'];

	if (!adminPassword) {
		adminPassword = nanoid(12);
		logger.info(`No admin password provided. Defaulting to "${adminPassword}"`);
	}

	const token = env['ADMIN_TOKEN'] ?? null;

	await usersService.createOne({
		...defaultAdminUser,
		identities: [{
			kind: PASSWORD_IDENTITY_KIND,
			value: adminEmail,
			primary: true,
		}],
		password: adminPassword,
		token,
		role,
	});
}
