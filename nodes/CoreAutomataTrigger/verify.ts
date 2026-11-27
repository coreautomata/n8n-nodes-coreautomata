import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Standard Webhooks verification (https://www.standardwebhooks.com), with node:crypto only.
 *
 * CoreAutomata signs ``{webhook-id}.{webhook-timestamp}.{raw body}`` with HMAC-SHA256. The key
 * is the base64 part of the subscription secret (``<prefix>_<base64>``). ``webhook-signature``
 * holds one or more space-separated ``v1,<base64>`` entries (two during a secret rotation);
 * any one matching is enough.
 */

export const TOLERANCE_SEC = 300;

export type HeaderBag = Record<string, string | string[] | undefined>;

export type VerifyFailure =
	| 'secret_invalid'
	| 'headers_missing'
	| 'timestamp_invalid'
	| 'timestamp_out_of_range'
	| 'no_v1_signature'
	| 'signature_mismatch';

export type VerifyResult =
	| { ok: true; webhookId: string; timestamp: number }
	| { ok: false; reason: VerifyFailure };

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const SECRET = /^[a-z]+_([A-Za-z0-9+/]+={0,2})$/;

/** Strict base64 decode: canonical padding only, so a lenient decoder never widens what verifies. */
function strictBase64(text: string): Buffer | null {
	if (!text || text.length % 4 !== 0 || !BASE64.test(text)) return null;
	const bytes = Buffer.from(text, 'base64');
	return bytes.toString('base64') === text ? bytes : null;
}

/** The HMAC key of a subscription secret, or null when the secret is not 24-64 bytes of base64. */
export function secretKey(secret: string): Buffer | null {
	const match = SECRET.exec(String(secret ?? '').trim());
	if (!match || !match[1]) return null;
	const key = strictBase64(match[1]);
	return key && key.length >= 24 && key.length <= 64 ? key : null;
}

function header(headers: HeaderBag, name: string): string {
	const direct = headers[name];
	const found =
		direct !== undefined
			? direct
			: Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1];
	if (Array.isArray(found)) return found.length === 1 ? String(found[0]) : '';
	return typeof found === 'string' ? found.trim() : '';
}

/** The base64 ``v1`` signature over ``{id}.{ts}.{body}``. */
export function sign(key: Buffer, webhookId: string, timestamp: number, body: Buffer): string {
	return createHmac('sha256', key)
		.update(`${webhookId}.${timestamp}.`, 'utf8')
		.update(body)
		.digest('base64');
}

export function verifyStandardWebhook(input: {
	secret: string;
	headers: HeaderBag;
	body: Buffer;
	nowSec: number;
	toleranceSec?: number;
}): VerifyResult {
	const key = secretKey(input.secret);
	if (!key) return { ok: false, reason: 'secret_invalid' };

	const webhookId = header(input.headers, 'webhook-id');
	const rawTimestamp = header(input.headers, 'webhook-timestamp');
	const signatures = header(input.headers, 'webhook-signature');
	if (!webhookId || !rawTimestamp || !signatures) return { ok: false, reason: 'headers_missing' };

	if (!/^[0-9]{1,12}$/.test(rawTimestamp)) return { ok: false, reason: 'timestamp_invalid' };
	const timestamp = Number(rawTimestamp);
	const tolerance = input.toleranceSec ?? TOLERANCE_SEC;
	if (Math.abs(input.nowSec - timestamp) > tolerance) return { ok: false, reason: 'timestamp_out_of_range' };

	const expected = Buffer.from(sign(key, webhookId, timestamp, input.body), 'base64');
	let sawV1 = false;
	let matched = false;
	for (const entry of signatures.split(' ')) {
		const comma = entry.indexOf(',');
		if (comma < 0 || entry.slice(0, comma) !== 'v1') continue;
		sawV1 = true;
		const candidate = strictBase64(entry.slice(comma + 1));
		// Compare every entry (no early exit) so timing does not reveal which one matched.
		if (candidate && candidate.length === expected.length && timingSafeEqual(candidate, expected)) matched = true;
	}
	if (!sawV1) return { ok: false, reason: 'no_v1_signature' };
	if (!matched) return { ok: false, reason: 'signature_mismatch' };
	return { ok: true, webhookId, timestamp };
}
