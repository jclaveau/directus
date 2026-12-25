import { ErrorCode } from './codes.js';
import type { ContainsNullValuesErrorExtensions } from './errors/contains-null-values.js';
import type {
	DatabasePoolExhaustedExtensions,
} from './errors/database-pool-exhausted.js';
import type { HitRateLimitErrorExtensions } from './errors/hit-rate-limit.js';
import type { IllegalAssetTransformationErrorExtensions } from './errors/illegal-asset-transformation.js';
import type { InvalidForeignKeyErrorExtensions } from './errors/invalid-foreign-key.js';
import type { InvalidPayloadErrorExtensions } from './errors/invalid-payload.js';
import type {
	InvalidAuthProviderConfigErrorExtensions,
} from './errors/invalid-auth-provider-config.js';
import type { InvalidQueryErrorExtensions } from './errors/invalid-query.js';
import type { ItemNotFoundErrorExtensions } from './errors/item-not-found.js';
import type { MethodNotAllowedErrorExtensions } from './errors/method-not-allowed.js';
import type { NotNullViolationErrorExtensions } from './errors/not-null-violation.js';
import type { RangeNotSatisfiableErrorExtensions } from './errors/range-not-satisfiable.js';
import type { RecordNotUniqueErrorExtensions } from './errors/record-not-unique.js';
import type { RouteNotFoundErrorExtensions } from './errors/route-not-found.js';
import type { ServiceUnavailableErrorExtensions } from './errors/service-unavailable.js';
import type { UnprocessableContentErrorExtensions } from './errors/unprocessable-content.js';
import type { UnsupportedMediaTypeErrorExtensions } from './errors/unsupported-media-type.js';
import type { ValueOutOfRangeErrorExtensions } from './errors/value-out-of-range.js';
import type { ValueTooLongErrorExtensions } from './errors/value-too-long.js';

type Map = {
	[ErrorCode.ContainsNullValues]: ContainsNullValuesErrorExtensions;
	[ErrorCode.DatabasePoolExhausted]: DatabasePoolExhaustedExtensions;
	[ErrorCode.IllegalAssetTransformation]: IllegalAssetTransformationErrorExtensions;
	[ErrorCode.InvalidForeignKey]: InvalidForeignKeyErrorExtensions;
	[ErrorCode.InvalidPayload]: InvalidPayloadErrorExtensions;
	[ErrorCode.InvalidAuthProviderConfig]: InvalidAuthProviderConfigErrorExtensions;
	[ErrorCode.InvalidQuery]: InvalidQueryErrorExtensions;
	[ErrorCode.ItemNotFound]: ItemNotFoundErrorExtensions;
	[ErrorCode.MethodNotAllowed]: MethodNotAllowedErrorExtensions;
	[ErrorCode.NotNullViolation]: NotNullViolationErrorExtensions;
	[ErrorCode.RangeNotSatisfiable]: RangeNotSatisfiableErrorExtensions;
	[ErrorCode.RecordNotUnique]: RecordNotUniqueErrorExtensions;
	[ErrorCode.RequestsExceeded]: HitRateLimitErrorExtensions;
	[ErrorCode.RouteNotFound]: RouteNotFoundErrorExtensions;
	[ErrorCode.ServiceUnavailable]: ServiceUnavailableErrorExtensions;
	[ErrorCode.UnprocessableContent]: UnprocessableContentErrorExtensions;
	[ErrorCode.UnsupportedMediaType]: UnsupportedMediaTypeErrorExtensions;
	[ErrorCode.ValueOutOfRange]: ValueOutOfRangeErrorExtensions;
	[ErrorCode.ValueTooLong]: ValueTooLongErrorExtensions;
};

/** Map error codes to error extensions. */
export type ExtensionsMap = {
	[code in ErrorCode]: code extends keyof Map ? Map[code] : never;
};
