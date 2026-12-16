import { cssVar } from '@directus/utils/browser';

const svg = (color: string, addDirectusLogo: boolean) => `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
	<style>
		circle {
			fill: ${color};
		}
	</style>

	<circle cx="100" cy="100" r="100"/>

	${
		addDirectusLogo
			? '<path fill="none" stroke="#FFF" stroke-width="3.2" stroke-linecap="round"'
				+ ' transform="translate(72.73 84.73) scale(2.1818)"'
				+ ' d="M-2 0A3 3 0 0 0 1 3A5 5 0 0 0 6 -2A8 8 0 0 0 -2 -10'
				+ 'A13 13 0 0 0 -15 3A21 21 0 0 0 6 24A34 34 0 0 0 40 -10"/>'
			: ''
	}
</svg>`;

export const generateFavicon = (color: string, addDirectusLogo = true) => {
	color = color || cssVar('--theme--primary');

	const icon = svg(color, addDirectusLogo);
	const wrapper = document.createElement('div');
	wrapper.innerHTML = icon.trim();

	if (wrapper.firstChild) {
		const iconSerialized = new XMLSerializer().serializeToString(wrapper.firstChild);

		return 'data:image/svg+xml;base64,' + window.btoa(iconSerialized);
	}

	throw Error(`Couldn't generate favicon`);
};
