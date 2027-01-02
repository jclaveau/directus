import {
	gmailAccountFromEnv,
	gmailMailReader,
	gmailSmtpEnv,
} from '@common/gmail-steps';
import { startOwnInstance } from '@utils/start-own-instance';
import {
	defineSingularWriteFeature,
} from '../db/routes/system/singular-write-steps';

const gmailAccount = gmailAccountFromEnv();
const { closeReader, ...mailReader } = gmailMailReader(gmailAccount);

defineSingularWriteFeature('./tests/gmail/gmail-mails.feature', {
	presetKeysByName: { 'gmail-user': gmailAccount.accountUser },
	instanceUrlOf(vendor) {
		return startOwnInstance(vendor, gmailSmtpEnv(gmailAccount));
	},
	mailReader,
	afterFeature() {
		return closeReader();
	},
});
