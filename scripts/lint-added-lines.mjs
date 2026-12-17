#!/usr/bin/env node
// Diff-aware style gate (`pnpm lint:added-lines`). Runs eslint with `eslint.style.config.js`
// (the single source of truth for what's enforced) and reports every ERROR it emits — but ONLY on
// lines ADDED vs the PR base. eslint is the engine; the diff filter keeps it new-code-only, so a
// touched file's pre-existing hits never pollute the PR. To change what gates, edit the CONFIG —
// turn a rule on/off there, not here. Quality/non-style rules are turned off in the config so they
// don't fire. See feedback_avoid_review_pane_soft_wrap + feedback_adopt_jeans_proven_configs.
//
// Usage: node scripts/lint-added-lines.mjs <baseRef> [--fix]
//   baseRef defaults to $LINEWIDTH_BASE; diffs merge-base(baseRef, HEAD) vs the working tree.
//   --fix applies eslint.style fixes to ADDED lines only (up to 6 passes), then checks as usual.

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { relative } from 'node:path';

const isFixRequested = process.argv.includes('--fix');
const positionalArgs = process.argv.slice(2).filter((arg) => !arg.startsWith('-'));
const base = positionalArgs[0] || process.env['LINEWIDTH_BASE'];
const maxFixPasses = 6;

// Ruling 75 A: an empty base reads as an unset variable, not as a skip
if (positionalArgs[0] === '') {
	console.error('✗ lint:added-lines: empty base ref (usage: <baseRef> [--fix])');
	process.exit(1);
}

const unknownFlag = process.argv
	.slice(2)
	// `--` alone is the end-of-options marker pnpm forwards (`pnpm … -- --fix`)
	.find((arg) => arg.startsWith('-') && arg !== '--fix' && arg !== '--');

// Rulings 73 A, 76 A: a mistyped flag would otherwise check without fixing
if (unknownFlag) {
	const flagJson = JSON.stringify(unknownFlag);

	console.error(`✗ lint:added-lines: unknown flag ${flagJson} (known: --fix)`);
	process.exit(1);
}

const extraArgument = positionalArgs[1];

// Ruling 74 A: a dropped argument would otherwise check without fixing
if (extraArgument !== undefined) {
	const argumentJson = JSON.stringify(extraArgument);

	console.error(
		`✗ lint:added-lines: unexpected argument ${argumentJson} `
			+ '(usage: <baseRef> [--fix])',
	);

	process.exit(1);
}

// Ruling 72 A: a fix asked for and skipped would read as a pass
if (!base && isFixRequested) {
	console.error(
		'✗ lint:added-lines: no base ref; pass one (e.g. origin/v11.10.1-hhh-dev)',
	);

	process.exit(1);
}

if (!base) {
	console.log('lint:added-lines: no base ref, skipping');
	process.exit(0);
}

function git(args) {
	return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
}

let mergeBase;
try {
	mergeBase = git(['merge-base', base, 'HEAD']).trim();
} catch {
	mergeBase = base;
}

function collectAddedLines() {
	// Map each changed lintable file to the set of line numbers it ADDS (the `+` side, vs the
	// working tree so a local run sees uncommitted edits; in CI the tree equals HEAD).
	// Histogram, not git's default: its Myers shortcut on a long file can pair the
	// wrong lines and mark old ones added.
	const diff = git([
		'diff',
		'--unified=0',
		'--diff-algorithm=histogram',
		mergeBase,
		'--',
		'*.ts',
		'*.tsx',
		'*.vue',
		'*.js',
		'*.mjs',
		'*.liquid',
		'*.feature',
	]);
	const addedByFile = new Map();

	// An upstream line whose only change is an appended blackbox audit tag keeps its
	// upstream style: reformatting it would break "never reformat untouched lines".
	const auditTagPattern = /^(.*?)\s*\/\/ bb-(?:out-of-scope|unit-only): .*$/;

	let file = null;
	let newLine = 0;
	let hunkRemovedLines = new Set();

	for (const raw of diff.split('\n')) {
		if (raw.startsWith('+++ ')) {
			file = raw.slice(4).replace(/^b\//, '');
			if (file !== '/dev/null' && !addedByFile.has(file)) addedByFile.set(file, new Set());
			continue;
		}

		if (raw.startsWith('@@')) {
			const match = raw.match(/\+(\d+)/);
			newLine = match ? Number(match[1]) : 0;
			hunkRemovedLines = new Set();
			continue;
		}

		if (raw.startsWith('-') && !raw.startsWith('---')) {
			hunkRemovedLines.add(raw.slice(1));
			continue;
		}

		if (raw.startsWith('+') && !raw.startsWith('+++')) {
			const untaggedLine = raw.slice(1).match(auditTagPattern)?.[1];
			const isOnlyTagged = untaggedLine !== undefined && hunkRemovedLines.has(untaggedLine);
			if (!isOnlyTagged) addedByFile.get(file)?.add(newLine);
			newLine++;
		}
	}

	// `git diff` omits UNTRACKED new files, so a brand-new file's lines slip the gate locally and only
	// surface in CI once committed. Treat every line of an untracked lintable file as added.
	const untracked = git(['ls-files', '--others', '--exclude-standard', '--', '*.ts', '*.tsx', '*.vue', '*.js', '*.mjs', '*.liquid', '*.feature'])
		.split('\n')
		.filter(Boolean);

	for (const path of untracked) {
		if (path.startsWith('tmp/')) continue; // local scratch (worktrees, repros), never part of the PR
		const content = readFileSync(path, 'utf8');
		// A trailing newline makes split('\n') yield a final empty element — drop it, or the phantom
		// last line inflates the count and flags a line that doesn't exist.
		const lineCount = content.split('\n').length - (content.endsWith('\n') ? 1 : 0);
		addedByFile.set(path, new Set(Array.from({ length: lineCount }, (_, index) => index + 1)));
	}
	return addedByFile;
}

let addedByFile = collectAddedLines();

// Lint/style tooling (eslint config, custom rules, this script's own dir) is exempt from the
// style gate — same policy as the codecov ignore. It's exercised by eslint / the gate, not product
// code, and shouldn't drag a vendored rule file under directus's style conventions.
function isToolingPath(file) {
	return file.startsWith('eslint-rules/') || file.startsWith('scripts/') || /\.config\.[cm]?[jt]s$/.test(file);
}

const eslintStyleArgs = ['exec', 'eslint', '--no-config-lookup', '--config', 'eslint.style.config.js'];

function runEslintJson(paths) {
	// eslint exits non-zero when it reports anything, so capture stdout from the throw too.
	try {
		return execFileSync('pnpm', [...eslintStyleArgs, '--format', 'json', ...paths], {
			encoding: 'utf8',
			maxBuffer: 128 * 1024 * 1024,
		});
	} catch (error) {
		return error.stdout;
	}
}

// Applies, in one file, every eslint fix whose whole range sits on added lines; returns the count.
function applyAddedLineFixes(eslintResult, addedLines) {
	const fileText = readFileSync(eslintResult.filePath, 'utf8');
	// eslint's fix ranges index the text after its leading BOM.
	const bomPrefix = fileText.startsWith('\uFEFF') ? '\uFEFF' : '';
	let fixedText = fileText.slice(bomPrefix.length);
	const lineStarts = [0];
	for (let newlineOffset = fixedText.indexOf('\n'); newlineOffset !== -1; newlineOffset = fixedText.indexOf('\n', newlineOffset + 1)) lineStarts.push(newlineOffset + 1);

	const lineOfOffset = (charOffset) => {
		let lowIndex = 0;
		let highIndex = lineStarts.length - 1;

		while (lowIndex < highIndex) {
			const middleIndex = Math.ceil((lowIndex + highIndex) / 2);
			if (lineStarts[middleIndex] <= charOffset) lowIndex = middleIndex;
			else highIndex = middleIndex - 1;
		}

		return lowIndex + 1;
	};

	const addedLineFixes = eslintResult.messages
		.filter((message) => message.fix)
		.map((message) => message.fix)
		.filter((eslintFix) => {
			for (let lineNumber = lineOfOffset(eslintFix.range[0]); lineNumber <= lineOfOffset(eslintFix.range[1]); lineNumber++) {
				if (!addedLines.has(lineNumber)) return false;
			}

			return true;
		})
		.sort((leftFix, rightFix) => rightFix.range[0] - leftFix.range[0]);

	let appliedFixCount = 0;
	let previousFixStart = Infinity;

	for (const eslintFix of addedLineFixes) {
		if (eslintFix.range[1] > previousFixStart) continue;
		fixedText = fixedText.slice(0, eslintFix.range[0]) + eslintFix.text + fixedText.slice(eslintFix.range[1]);
		previousFixStart = eslintFix.range[0];
		appliedFixCount++;
	}

	if (appliedFixCount > 0) writeFileSync(eslintResult.filePath, bomPrefix + fixedText);
	return appliedFixCount;
}

if (isFixRequested) {
	for (let passNumber = 1; passNumber <= maxFixPasses; passNumber++) {
		const filesToFix = [...addedByFile.keys()].filter((filePath) => addedByFile.get(filePath).size > 0 && !isToolingPath(filePath));
		if (filesToFix.length === 0) break;

		let appliedFixTotal = 0;

		for (const eslintResult of JSON.parse(runEslintJson(filesToFix) || '[]')) {
			const addedLines = addedByFile.get(relative(process.cwd(), eslintResult.filePath));
			if (addedLines) appliedFixTotal += applyAddedLineFixes(eslintResult, addedLines);
		}

		console.log(`pass ${passNumber} applied ${appliedFixTotal}`);
		if (appliedFixTotal === 0) break;
		addedByFile = collectAddedLines();
	}
}

const files = [...addedByFile.keys()].filter((f) => addedByFile.get(f).size > 0 && !isToolingPath(f));

if (files.length === 0) {
	console.log('✓ no added lines to check');
	process.exit(0);
}

const raw = runEslintJson(files);

// A non-zero exit is normal (eslint found violations) AND abnormal (config load / crash). The two
// differ by stdout: a report is a JSON array, a crash leaves stdout empty and the reason on stderr.
// Without this the JSON.parse below throws an opaque SyntaxError and the gate dies mid-parse instead
// of surfacing the real failure.
let parsed;
try {
	parsed = JSON.parse(raw);
} catch {
	console.error('✗ eslint produced no JSON — it likely failed to run (bad config, crash):');
	console.error(raw || '(no output)');
	process.exit(1);
}

const violations = [];
// The repo's own rules (`local/*`) are registered as warnings, and a warning is
// invisible to the severity check below — so nobody, human or model, ever sees them.
// Collected separately and printed: advice on the added lines, never a gate.
const advisories = [];

for (const result of parsed) {
	const rel = relative(process.cwd(), result.filePath);
	const added = addedByFile.get(rel);
	if (!added) continue;

	for (const message of result.messages) {
		if (!message.ruleId || !added.has(message.line)) continue;

		if (message.severity === 2) {
			violations.push(`${rel}:${message.line}  ${message.ruleId}: ${message.message}`);
		} else if (message.ruleId.startsWith('local/')) {
			advisories.push(`${rel}:${message.line}  ${message.ruleId}: ${message.message}`);
		}
	}
}

if (advisories.length > 0) {
	console.log(`\n${advisories.length} added line(s) worth a second look (advice, not a gate):`);
	for (const entry of advisories) console.log(`  ${entry}`);
	console.log('');
}

if (violations.length > 0) {
	console.error(`\n✗ ${violations.length} added line(s) breaking style — verticalize / extract a const / wrap:`);
	for (const entry of violations) console.error(`  ${entry}`);
	process.exit(1);
}

console.log('✓ no added lines breaking style');
