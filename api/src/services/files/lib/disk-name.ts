/**
 * Whether one segment of a path names a folder or file of its own: not empty,
 * `.` or `..`.
 */
export function isPlainPathSegment(pathSegment: string) {
	return !['', '.', '..'].includes(pathSegment);
}

/**
 * Why a `filename_disk` is refused, or null when it is a normalised relative
 * path. A driver resolves the name under its root, so `/a`, `./a` or `a/../b`
 * would reach a file the row doesn't name.
 */
export function unnormalisedDiskNameReason(filenameDisk: string): string | null { // bb-out-of-scope: #709 file storage
	if (filenameDisk === '') {
		return '"filename_disk" can\'t be empty';
	}

	const isNormalised = filenameDisk.split('/').every(isPlainPathSegment);

	if (isNormalised) {
		return null;
	}

	return `"filename_disk" "${filenameDisk}" must be a relative path`
		+ ' without empty, "." or ".." segments';
}
