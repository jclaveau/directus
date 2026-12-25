// The front pages a mail links to, standing in for a site's own pages: the
// USER_*_URL variables of the blackbox instances point here.
const USER_PAGE_NAMES = [
	'reset-password',
	'verify-email',
	'accept-invite',
	'login',
	'account',
];

export default (router) => {
	for (const pageName of USER_PAGE_NAMES) {
		router.get(`/${pageName}`, (_req, res) => {
			res.type('html').send(`<!doctype html><title>${pageName}</title>`);
		});
	}
};
