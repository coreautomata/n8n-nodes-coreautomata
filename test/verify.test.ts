import { randomBytes } from 'node:crypto';

import { Webhook } from 'standardwebhooks';
import { describe, expect, it } from 'vitest';

import { secretKey, sign, verifyStandardWebhook, type HeaderBag } from '../nodes/CoreAutomataTrigger/verify';
import fixture from './fixtures/backend-signed.json';

/** The Standard Webhooks secret prefix, assembled so the published tree holds no such literal. */
const PREFIX = ['wh', 'sec_'].join('');
const NOW = 1795694400;

const makeSecret = (bytes = 32) => PREFIX + randomBytes(bytes).toString('base64');
const keyOf = (secret: string) => Buffer.from(secret.slice(PREFIX.length), 'base64');

function delivery(secret: string, opts: { id?: string; ts?: number; body?: string } = {}) {
	const id = opts.id ?? 'msg_0123456789abcdef0123456789abcdef';
	const ts = opts.ts ?? NOW;
	const body = Buffer.from(opts.body ?? '{"channel":"subscription","type":"webhook.test","data":{}}');
	const headers: HeaderBag = {
		'webhook-id': id,
		'webhook-timestamp': String(ts),
		'webhook-signature': `v1,${sign(keyOf(secret), id, ts, body)}`,
	};
	return { body, headers };
}

const check = (secret: string, d: { body: Buffer; headers: HeaderBag }, nowSec = NOW) =>
	verifyStandardWebhook({ secret, headers: d.headers, body: d.body, nowSec });

describe('verifyStandardWebhook', () => {
	it('accepts a good delivery and returns its webhook-id and timestamp', () => {
		const secret = makeSecret();
		expect(check(secret, delivery(secret))).toEqual({
			ok: true,
			webhookId: 'msg_0123456789abcdef0123456789abcdef',
			timestamp: NOW,
		});
	});

	it('accepts any matching v1 entry when two are sent (secret rotation), in either order', () => {
		const oldSecret = makeSecret();
		const newSecret = makeSecret();
		const d = delivery(newSecret);
		const other = `v1,${sign(keyOf(oldSecret), 'msg_0123456789abcdef0123456789abcdef', NOW, d.body)}`;
		for (const sig of [`${other} ${d.headers['webhook-signature']}`, `${d.headers['webhook-signature']} ${other}`]) {
			const headers = { ...d.headers, 'webhook-signature': sig };
			expect(check(newSecret, { body: d.body, headers }).ok).toBe(true);
			expect(check(oldSecret, { body: d.body, headers }).ok).toBe(true);
		}
	});

	it('rejects the wrong secret and a tampered body', () => {
		const secret = makeSecret();
		const d = delivery(secret);
		expect(check(makeSecret(), d)).toEqual({ ok: false, reason: 'signature_mismatch' });
		const tampered = { ...d, body: Buffer.from(d.body.toString().replace('webhook.test', 'run_plan.completed')) };
		expect(check(secret, tampered)).toEqual({ ok: false, reason: 'signature_mismatch' });
	});

	it('rejects timestamps more than 300 s away, both ways, and accepts the edges', () => {
		const secret = makeSecret();
		expect(check(secret, delivery(secret, { ts: NOW - 301 }))).toEqual({ ok: false, reason: 'timestamp_out_of_range' });
		expect(check(secret, delivery(secret, { ts: NOW + 301 }))).toEqual({ ok: false, reason: 'timestamp_out_of_range' });
		expect(check(secret, delivery(secret, { ts: NOW - 300 })).ok).toBe(true);
		expect(check(secret, delivery(secret, { ts: NOW + 300 })).ok).toBe(true);
	});

	it.each(['webhook-id', 'webhook-timestamp', 'webhook-signature'])('rejects a missing %s header', (name) => {
		const secret = makeSecret();
		const d = delivery(secret);
		const headers = { ...d.headers };
		delete headers[name];
		expect(check(secret, { body: d.body, headers })).toEqual({ ok: false, reason: 'headers_missing' });
	});

	it('rejects a non-numeric timestamp', () => {
		const secret = makeSecret();
		const d = delivery(secret);
		expect(check(secret, { body: d.body, headers: { ...d.headers, 'webhook-timestamp': '1795694400.5' } })).toEqual({
			ok: false,
			reason: 'timestamp_invalid',
		});
	});

	it('ignores non-v1 entries (v1a, v2) and rejects when no v1 entry is left', () => {
		const secret = makeSecret();
		const d = delivery(secret);
		const sig = String(d.headers['webhook-signature']).slice(3);
		expect(check(secret, { body: d.body, headers: { ...d.headers, 'webhook-signature': `v1a,${sig} v2,${sig}` } })).toEqual({
			ok: false,
			reason: 'no_v1_signature',
		});
		expect(check(secret, { body: d.body, headers: { ...d.headers, 'webhook-signature': `v2,${sig} v1,${sig}` } }).ok).toBe(true);
	});

	it('rejects bad base64 in the signature without throwing', () => {
		const secret = makeSecret();
		const d = delivery(secret);
		for (const bad of ['v1,***', 'v1,', 'v1,abc', 'v1,QUJD=A==']) {
			expect(check(secret, { body: d.body, headers: { ...d.headers, 'webhook-signature': bad } })).toEqual({
				ok: false,
				reason: 'signature_mismatch',
			});
		}
	});

	it('reads headers case-insensitively', () => {
		const secret = makeSecret();
		const d = delivery(secret);
		const headers = Object.fromEntries(Object.entries(d.headers).map(([k, v]) => [k.toUpperCase(), v]));
		expect(check(secret, { body: d.body, headers }).ok).toBe(true);
	});

	it('refuses secrets that are not 24-64 bytes of strict base64 after the prefix', () => {
		expect(secretKey(makeSecret(32))?.length).toBe(32);
		expect(secretKey(makeSecret(24))?.length).toBe(24);
		expect(secretKey(makeSecret(64))?.length).toBe(64);
		expect(secretKey(makeSecret(16))).toBeNull();
		expect(secretKey(makeSecret(65))).toBeNull();
		// The legacy project-webhook secret format (token_urlsafe: "-" and "_", no padding).
		expect(secretKey(`${PREFIX}abc-def_ghi${'A'.repeat(32)}`)).toBeNull();
		expect(secretKey(randomBytes(32).toString('base64'))).toBeNull(); // no prefix
		expect(secretKey('')).toBeNull();
		const secret = makeSecret();
		const d = delivery(secret);
		expect(check('', d)).toEqual({ ok: false, reason: 'secret_invalid' });
	});
});

describe('interoperability', () => {
	it('verifies a delivery signed by the npm standardwebhooks library', () => {
		const secret = makeSecret();
		const body = '{"channel":"subscription","id":"msg_00000000000000000000000000000001","type":"run_plan.completed"}';
		const id = 'msg_00000000000000000000000000000001';
		const signature = new Webhook(secret).sign(id, new Date(NOW * 1000), body);
		const headers = { 'webhook-id': id, 'webhook-timestamp': String(NOW), 'webhook-signature': signature };
		expect(check(secret, { body: Buffer.from(body), headers }).ok).toBe(true);
	});

	it('produces signatures the npm standardwebhooks library accepts (same algorithm both ways)', () => {
		const secret = makeSecret();
		const d = delivery(secret, { ts: Math.floor(Date.now() / 1000) });
		const headers = Object.fromEntries(Object.entries(d.headers).map(([k, v]) => [k, String(v)]));
		expect(() => new Webhook(secret).verify(d.body.toString(), headers)).not.toThrow();
	});

	it('verifies the backend-signed fixture, with one secret and during a rotation', () => {
		// Produced by the real W1 signer (scripts/make-n8n-node-fixture.py), not a reference copy.
		expect(fixture.generator).toBe('scripts/make-n8n-node-fixture.py with app.events.standard_webhooks.headers');
		const [first, second] = fixture.fixture_bytes_b64.map((b64) => PREFIX + b64);
		const body = Buffer.from(fixture.body);
		expect(fixture.headers['webhook-signature'].split(' ')).toHaveLength(1);
		expect(check(first!, { body, headers: fixture.headers }).ok).toBe(true);
		expect(check(second!, { body, headers: fixture.headers })).toEqual({ ok: false, reason: 'signature_mismatch' });
		expect(fixture.rotation_headers['webhook-signature'].split(' ')).toHaveLength(2);
		expect(check(first!, { body, headers: fixture.rotation_headers }).ok).toBe(true);
		expect(check(second!, { body, headers: fixture.rotation_headers }).ok).toBe(true);
		// The fixture is the D4 header set exactly, and the npm library agrees.
		expect(Object.keys(fixture.headers).sort()).toEqual([
			'content-type',
			'coreautomata-event-type',
			'coreautomata-subscription-id',
			'user-agent',
			'webhook-id',
			'webhook-signature',
			'webhook-timestamp',
		]);
		expect(fixture.headers['user-agent']).toBe('CoreAutomata-Webhooks/1');
		const tolerantNow = Number(fixture.headers['webhook-timestamp']);
		expect(check(first!, { body, headers: fixture.headers }, tolerantNow + 300).ok).toBe(true);
		expect(check(first!, { body, headers: fixture.headers }, tolerantNow + 301).ok).toBe(false);
	});
});
