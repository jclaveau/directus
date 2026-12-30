//#region src/services/files/lib/disk-name.ts
/**
* Whether one segment of a path names a folder or file of its own: not empty,
* `.` or `..`.
*/
function isPlainPathSegment(pathSegment) {
	return ![
		"",
		".",
		".."
	].includes(pathSegment);
}
/**
* Why a `filename_disk` is refused, or null when it is a normalised relative
* path. A driver resolves the name under its root, so `/a`, `./a` or `a/../b`
* would reach a file the row doesn't name.
*/
function unnormalisedDiskNameReason(filenameDisk) {
	if (filenameDisk === "") return "\"filename_disk\" can't be empty";
	if (filenameDisk.split("/").every(isPlainPathSegment)) return null;
	return `"filename_disk" "${filenameDisk}" must be a relative path without empty, "." or ".." segments`;
}

//#endregion
export { isPlainPathSegment, unnormalisedDiskNameReason };