/* eslint-disable no-console */
// Copy the statement counts a failed blackbox run printed into the .feature files:
//   node tests/blackbox/copy-statement-counts.mjs <ci-log> [blackbox-root]
// <ci-log> is a job log (`gh api repos/O/R/actions/jobs/<id>/logs`) or the output of
// `gh run view <id> --log-failed`. For each scenario failing on the step
// "on postgres the requests ran these statements:", the table holding the rows the
// step was given is replaced by the table the run printed. Counts are copied from a
// run, never computed. [blackbox-root] defaults to this script's folder, the one the
// logged test paths are relative to.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const STATEMENT_COUNTS_STEP = 'on postgres the requests ran these statements:';
const [logPath, givenRoot] = process.argv.slice(2);

if (!logPath) {
	console.error(
		'usage: node copy-statement-counts.mjs <ci-log> [blackbox-root]',
	);

	process.exit(2);
}

const blackboxRoot = givenRoot ?? dirname(fileURLToPath(import.meta.url));

// GitHub prefixes each line with "<job>\t<step>\t" (--log-failed) or a timestamp,
// and vitest colours its output.
const logText = readFileSync(logPath, 'utf8')
	.split('\n')
	.map((logLine) => {
		return logLine
		// eslint-disable-next-line no-control-regex
			.replace(/\u001B\[[0-9;]*m/g, '')
			.replace(/^[^\t\n]*\t[^\t\n]*\t/, '')
			.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/, '');
	})
	.join('\n');

const failBlocks = logText.split(/\n FAIL +db +/).slice(1);

if (failBlocks.length === 0) {
	console.error(`${JSON.stringify(logPath)} holds no " FAIL  db " block.`);
	process.exit(1);
}

// vitest prints the FAIL headers of identical errors over one body, after the
// last header: each header before it takes the next block's body.
for (let blockIndex = failBlocks.length - 2; blockIndex >= 0; blockIndex--) {
	const [blockHead, ...blockBody] = failBlocks[blockIndex].split('\n');

	if (blockBody.join('\n').trim() === '') {
		const nextBody = failBlocks[blockIndex + 1].split('\n').slice(1);
		failBlocks[blockIndex] = [blockHead, ...nextBody].join('\n');
	}
}

const featureTexts = new Map();
const skippedScenarios = [];
let replacedCount = 0;

for (const failBlock of failBlocks) {
	const headParts = failBlock.split('\n')[0].split(' > ').map((headPart) => {
		return headPart.trim();
	});

	const testPath = headParts[0];
	const scenarioTitle = headParts.at(-1);

	const skipScenario = (skipReason) => {
		skippedScenarios.push([
			`${JSON.stringify(testPath)} > ${JSON.stringify(scenarioTitle)}:`,
			skipReason,
		].join(' '));
	};

	if (!failBlock.includes(`Failing step: "${STATEMENT_COUNTS_STEP}"`)) {
		skipScenario('fails on another step');
		continue;
	}

	const argumentsMatch = failBlock.match(/Step arguments: (\[\[.*?\]\])\n/);

	const printedMatch = failBlock.match(
		/Error: The requests ran these statements:\n((?:\|.*\|\n)+)/,
	);

	if (!argumentsMatch || !printedMatch) {
		skipScenario('its step arguments or printed table could not be read');
		continue;
	}

	const givenRows = JSON.parse(argumentsMatch[1])[0];
	const printedLines = printedMatch[1].trimEnd().split('\n');
	const featurePath = join(blackboxRoot, testPath.replace(/\.test\.ts$/, '.feature'));

	if (!featureTexts.has(featurePath)) {
		try {
			featureTexts.set(featurePath, readFileSync(featurePath, 'utf8'));
		}
		catch {
			skipScenario(`no feature at ${JSON.stringify(featurePath)}`);
			continue;
		}
	}

	const featureLines = featureTexts.get(featurePath).split('\n');

	const scenarioStart = featureLines.findIndex((featureLine) => {
		return featureLine.trim().replace(/^Scenario(?: Outline)?: /, '')
			=== scenarioTitle && /^\s*Scenario/.test(featureLine);
	});

	if (scenarioStart === -1) {
		skipScenario('no scenario of that name in the feature');
		continue;
	}

	let scenarioEnd = featureLines.findIndex((featureLine, lineIndex) => {
		return lineIndex > scenarioStart && /^\s*(Scenario|Rule)/.test(featureLine);
	});

	if (scenarioEnd === -1) {
		scenarioEnd = featureLines.length;
	}

	let tableReplaced = false;

	for (let stepIndex = scenarioStart; stepIndex < scenarioEnd; stepIndex++) {
		if (!featureLines[stepIndex].includes(STATEMENT_COUNTS_STEP)) {
			continue;
		}

		let tableEnd = stepIndex + 1;

		while (tableEnd < scenarioEnd && featureLines[tableEnd].trim().startsWith('|')) {
			tableEnd++;
		}

		const [headerCells, ...bodyRows] = featureLines
			.slice(stepIndex + 1, tableEnd)
			.map((tableLine) => {
				return tableLine
					.trim()
					.replace(/^\||\|$/g, '')
					.split('|')
					.map((tableCell) => {
						return tableCell.trim();
					});
			});

		const tableJson = JSON.stringify(bodyRows.map((rowCells) => {
			return Object.fromEntries(headerCells.map((headerCell, cellIndex) => {
				return [headerCell, rowCells[cellIndex]];
			}));
		}));

		if (tableJson !== JSON.stringify(givenRows)) {
			continue;
		}

		const tableIndent = featureLines[stepIndex + 1].match(/^\s*/)[0];

		featureLines.splice(
			stepIndex + 1,
			tableEnd - stepIndex - 1,
			...printedLines.map((printedLine) => {
				return tableIndent + printedLine;
			}),
		);

		tableReplaced = true;
		break;
	}

	if (!tableReplaced) {
		skipScenario('no statement table holds the rows the step was given');
		continue;
	}

	featureTexts.set(featurePath, featureLines.join('\n'));
	writeFileSync(featurePath, featureLines.join('\n'));
	replacedCount++;
}

console.log(`replaced ${replacedCount} statement table(s)`);

for (const skippedScenario of skippedScenarios) {
	console.log(`skipped ${skippedScenario}`);
}

if (replacedCount === 0) {
	process.exit(1);
}
