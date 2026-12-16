import { cssVar } from '@directus/utils/browser';

// Gaps of the module-bar sprite's first frame, in spiral units:
// [x, y, rotation, width, opacity]
const spiralGaps = [
	[1, 3, 0, 0.8, 0.333],
	[-1.121, 2.121, 45, 0.64, 0.167],
	[6, -2, -90, 1.28, 0.667],
	[4.536, 1.536, -45, 1.04, 0.5],
	[-2, -10, -180, 2.08, 1],
	[3.657, -7.657, -135, 1.68, 0.833],
	[-15, 3, 90, 3.36, 1],
	[-11.192, -6.192, 135, 2.72, 1],
	[6, 24, 0, 5.44, 1],
	[-8.849, 17.849, 45, 4.4, 1],
	[40, -10, -90, 8.8, 1],
	[30.042, 14.042, -45, 7.12, 1],
];

const spiralMark = `
	<g transform="translate(62.5 79) scale(3)">
		<mask id="gap" maskUnits="userSpaceOnUse" x="-20" y="-15" width="65" height="45">
			<rect x="-20" y="-15" width="65" height="45" fill="#fff"/>
			${
				spiralGaps
				.map(([x, y, rotation, width, opacity]) => {
					return `<rect x="${-width! / 2}" y="-4.84" width="${width}" height="9.68"`
						+ ` transform="translate(${x} ${y}) rotate(${rotation})"`
						+ ` fill-opacity="${opacity}"/>`;
				})
				.join('')
			}
		</mask>
		<path fill="none" stroke="#FFF" stroke-width="4.4" stroke-linecap="round"
			mask="url(#gap)"
			d="M-2 0A3 3 0 0 0 1 3A5 5 0 0 0 6 -2A8 8 0 0 0 -2 -10
				A13 13 0 0 0 -15 3A21 21 0 0 0 6 24A34 34 0 0 0 40 -10"/>
	</g>`;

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
			? spiralMark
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
