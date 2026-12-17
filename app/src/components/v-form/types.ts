import { DeepPartial, Field } from '@directus/types';
import type { InvalidDateAdjustmentError } from '@directus/utils';

export type FormField = DeepPartial<Field> & {
	field: string;
	name: string;
	hideLabel?: boolean;
	hideLoader?: boolean;
	conditionDateAdjustmentError?: InvalidDateAdjustmentError;
};
