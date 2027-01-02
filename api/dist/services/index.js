import { __export } from "../_virtual/rolldown_runtime.js";
import { PayloadService } from "./payload.js";
import { ItemsService, emitActionEvents } from "./items.js";
import { AccessService } from "./access.js";
import { ActivityService } from "./activity.js";
import { FilesService, deleteFileAndThumbnails } from "./files.js";
import { AssetsService } from "./assets.js";
import { SettingsService } from "./settings.js";
import { TFAService, holdsSecondFactor } from "./tfa.js";
import { AuthenticationService } from "./authentication.js";
import { FieldsService } from "./fields.js";
import { RelationsService } from "./relations.js";
import { CollectionsService } from "./collections.js";
import { MailService } from "./mail/index.js";
import { AuthEventsService } from "./auth-events.js";
import { UserIdentitiesService } from "./user-identities.js";
import { UserEmailsService } from "./user-emails.js";
import { UsersService, activateRegisteredUser, readAddressRegistrationOrRefuse, readPublicRegistrationOrRefuse, removeSquattedAccess } from "./users.js";
import { NotificationsService, initNotificationEmails } from "./notifications.js";
import { CommentsService } from "./comments.js";
import { DashboardsService } from "./dashboards.js";
import { FlowsService } from "./flows.js";
import { RevisionsService } from "./revisions.js";
import { ExtensionReadError, ExtensionsService } from "./extensions.js";
import { FoldersService } from "./folders.js";
import { PresetsService } from "./presets.js";
import { RolesService } from "./roles.js";
import { ServerService } from "./server.js";
import { SpecificationService } from "./specifications.js";
import { UtilsService } from "./utils.js";
import { VersionsService } from "./versions.js";
import { GraphQLService } from "./graphql/index.js";
import { MetaService } from "./meta.js";
import { OperationsService } from "./operations.js";
import { PanelsService } from "./panels.js";
import { PermissionsService } from "./permissions.js";
import { PoliciesService } from "./policies.js";
import { SchemaService } from "./schema.js";
import { SharesService } from "./shares.js";
import { TranslationsService } from "./translations.js";
import { WebhooksService } from "./webhooks.js";
import { WebSocketService } from "./websocket.js";
import { ExportService, ImportService, exportMimeTypes, getHeadingsForCsvExport } from "./import-export.js";

//#region src/services/index.ts
var services_exports = /* @__PURE__ */ __export({
	AccessService: () => AccessService,
	ActivityService: () => ActivityService,
	AssetsService: () => AssetsService,
	AuthEventsService: () => AuthEventsService,
	AuthenticationService: () => AuthenticationService,
	CollectionsService: () => CollectionsService,
	CommentsService: () => CommentsService,
	DashboardsService: () => DashboardsService,
	ExportService: () => ExportService,
	ExtensionReadError: () => ExtensionReadError,
	ExtensionsService: () => ExtensionsService,
	FieldsService: () => FieldsService,
	FilesService: () => FilesService,
	FlowsService: () => FlowsService,
	FoldersService: () => FoldersService,
	GraphQLService: () => GraphQLService,
	ImportService: () => ImportService,
	ItemsService: () => ItemsService,
	MailService: () => MailService,
	MetaService: () => MetaService,
	NotificationsService: () => NotificationsService,
	OperationsService: () => OperationsService,
	PanelsService: () => PanelsService,
	PayloadService: () => PayloadService,
	PermissionsService: () => PermissionsService,
	PoliciesService: () => PoliciesService,
	PresetsService: () => PresetsService,
	RelationsService: () => RelationsService,
	RevisionsService: () => RevisionsService,
	RolesService: () => RolesService,
	SchemaService: () => SchemaService,
	ServerService: () => ServerService,
	SettingsService: () => SettingsService,
	SharesService: () => SharesService,
	SpecificationService: () => SpecificationService,
	TFAService: () => TFAService,
	TranslationsService: () => TranslationsService,
	UserEmailsService: () => UserEmailsService,
	UserIdentitiesService: () => UserIdentitiesService,
	UsersService: () => UsersService,
	UtilsService: () => UtilsService,
	VersionsService: () => VersionsService,
	WebSocketService: () => WebSocketService,
	WebhooksService: () => WebhooksService,
	activateRegisteredUser: () => activateRegisteredUser,
	deleteFileAndThumbnails: () => deleteFileAndThumbnails,
	emitActionEvents: () => emitActionEvents,
	exportMimeTypes: () => exportMimeTypes,
	getHeadingsForCsvExport: () => getHeadingsForCsvExport,
	holdsSecondFactor: () => holdsSecondFactor,
	initNotificationEmails: () => initNotificationEmails,
	readAddressRegistrationOrRefuse: () => readAddressRegistrationOrRefuse,
	readPublicRegistrationOrRefuse: () => readPublicRegistrationOrRefuse,
	removeSquattedAccess: () => removeSquattedAccess
});

//#endregion
export { AccessService, ActivityService, AssetsService, AuthEventsService, AuthenticationService, CollectionsService, CommentsService, DashboardsService, ExportService, ExtensionReadError, ExtensionsService, FieldsService, FilesService, FlowsService, FoldersService, GraphQLService, ImportService, ItemsService, MailService, MetaService, NotificationsService, OperationsService, PanelsService, PayloadService, PermissionsService, PoliciesService, PresetsService, RelationsService, RevisionsService, RolesService, SchemaService, ServerService, SettingsService, SharesService, SpecificationService, TFAService, TranslationsService, UserEmailsService, UserIdentitiesService, UsersService, UtilsService, VersionsService, WebSocketService, WebhooksService, activateRegisteredUser, deleteFileAndThumbnails, emitActionEvents, exportMimeTypes, getHeadingsForCsvExport, holdsSecondFactor, initNotificationEmails, readAddressRegistrationOrRefuse, readPublicRegistrationOrRefuse, removeSquattedAccess, services_exports };