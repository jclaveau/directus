import { createSocket } from 'node:dgram';
import { once } from 'node:events';

/** The mail servers of a domain, none when it has no MX, or the failure code */
type MxAnswer = string[] | 'SERVFAIL';

const HEADER_BYTES = 12;
const TYPE_AND_CLASS_BYTES = 4;
const RESPONSE_FLAGS = 0x8180;
const SERVFAIL_CODE = 2;
const NXDOMAIN_CODE = 3;

/**
 * A DNS server on a local port of its own, for the instances started with its
 * `resolverNodeOption`: it answers the MX records of `answersByDomain`, and NXDOMAIN
 * for any other domain. A mail server `''` is a null MX (RFC 7505).
 */
export async function startDnsServer(answersByDomain: Record<string, MxAnswer>) {
	const dnsSocket = createSocket('udp4');

	dnsSocket.on('message', (queryMessage, { port, address }) => {
		dnsSocket.send(answerOf(queryMessage, answersByDomain), port, address);
	});

	dnsSocket.bind(0, '127.0.0.1');
	await once(dnsSocket, 'listening');

	// Node reads its DNS servers from the machine, no env variable names them
	const preloadSource = 'import dns from "node:dns";'
		+ 'import { syncBuiltinESMExports } from "node:module";'
		+ 'dns.promises;'
		+ `dns.setServers(["127.0.0.1:${dnsSocket.address().port}"]);`
		+ 'syncBuiltinESMExports();';

	return {
		resolverNodeOption:
			`--import=data:text/javascript,${encodeURIComponent(preloadSource)}`,
		closeServer() {
			dnsSocket.close();
		},
	};
}

function answerOf(
	queryMessage: Buffer,
	answersByDomain: Record<string, MxAnswer>,
) {
	const nameLabels: string[] = [];
	let nameOffset = HEADER_BYTES;

	while (queryMessage[nameOffset] !== 0) {
		const labelEnd = nameOffset + 1 + queryMessage[nameOffset]!;
		nameLabels.push(queryMessage.toString('ascii', nameOffset + 1, labelEnd));
		nameOffset = labelEnd;
	}

	const mxAnswer = answersByDomain[nameLabels.join('.').toLowerCase()];

	const mailServers = Array.isArray(mxAnswer)
		? mxAnswer
		: [];

	const failureCode = mxAnswer === 'SERVFAIL'
		? SERVFAIL_CODE
		: NXDOMAIN_CODE;

	const responseCode = Array.isArray(mxAnswer)
		? 0
		: failureCode;

	const header = Buffer.alloc(HEADER_BYTES);
	queryMessage.copy(header, 0, 0, 2);

	header.writeUInt16BE(RESPONSE_FLAGS | responseCode, 2);
	header.writeUInt16BE(1, 4);
	header.writeUInt16BE(mailServers.length, 6);

	return Buffer.concat([
		header,
		queryMessage.subarray(HEADER_BYTES, nameOffset + 1 + TYPE_AND_CLASS_BYTES),
		...mailServers.map(mxRecordOf),
	]);
}

function mxRecordOf(mailServer: string) {
	const serverName = Buffer.concat([
		...mailServer.split('.').filter(Boolean)
			.map((label) => Buffer.from([label.length, ...Buffer.from(label)])),
		Buffer.from([0]),
	]);

	const recordHeader = Buffer.alloc(14);
	// The name asked, the type MX and the class IN
	recordHeader.writeUInt16BE(0xc000 | HEADER_BYTES, 0);
	recordHeader.writeUInt16BE(15, 2);
	recordHeader.writeUInt16BE(1, 4);
	recordHeader.writeUInt16BE(serverName.length + 2, 10);
	recordHeader.writeUInt16BE(10, 12);

	return Buffer.concat([recordHeader, serverName]);
}
