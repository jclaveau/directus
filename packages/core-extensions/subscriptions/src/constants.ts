export const MANAGED_BY_SUBSCRIPTIONS = '@scalabus/subscriptions';

export const WEBHOOK_MOUNT_PATH = '/subscriptions/webhooks';

/** Statuses after which the provider never changes the subscription again. */
export const TERMINAL_STATUSES = ['canceled', 'expired', 'incomplete_expired'];

/**
 * Statuses of a row the payer still holds or is paying for: one per exclusive
 * group, or per plan in no group, until it ends at its period end.
 */
export const RUNNING_STATUSES = ['pending', 'active', 'trialing', 'past_due'];

export const RUNNING_GROUP_INDEX = 'subscriptions_running_group_unique';

export const RUNNING_PLAN_INDEX = 'subscriptions_running_plan_unique';

/** One row per payer awaiting its payment: their last checkout. */
export const PENDING_CHECKOUT_INDEX = 'subscriptions_pending_checkout_unique';
