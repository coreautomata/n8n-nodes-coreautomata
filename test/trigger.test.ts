import { createHash } from 'node:crypto';

import { NodeApiError, NodeOperationError } from 'n8n-workflow';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CoreAutomataTrigger, DEDUPE_SEC } from '../nodes/CoreAutomataTrigger/CoreAutomataTrigger.node';
import { SUBSCRIBABLE_EVENTS } from '../nodes/CoreAutomataTrigger/events';
import { sign } from '../nodes/CoreAutomataTrigger/verify';
import { hookContext, webhookContext } from './context';
import { MockSubscriptionsApi, newSecret } from './mockApi';

const PREFIX = ['wh', 'sec_'].join('');
const URL_A = 'https://n8n.example.com/webhook/abc/webhook';
const NOW = 1795694400;
const trigger = new CoreAutomataTrigger();
const hooks = trigger.webhookMethods.default;

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

describe('create', () => {
	it('creates a subscription with source n8n and the filter, and stores id and secret', async () => {
		const api = new MockSubscriptionsApi();
		const ctx = hookContext({ api, params: { options: { onlyNotPassed: true, includeAppRuns: true } } });
		expect(await hooks.create.call(ctx)).toBe(true);
		const [post] = api.posts();
		expect(post!.url).toBe(`${api.baseUrl}/api/v1/webhook-subscriptions`);
		expect(post!.body).toEqual({
			project_id: 'proj_1',
			kind: 'webhook',
			url: URL_A,
			events: ['run_plan.completed', 'intent_run.completed'],
			filter: { run_sources: ['api', 'schedule', 'ui'], run_status_in: ['failed', 'error', 'skipped'] },
			description: 'n8n workflow wf_42',
			source: 'n8n',
		});
		const key = String(post!.headers['Idempotency-Key']);
		expect(key).toMatch(new RegExp(`^n8n-wf_42-${sha256(URL_A).slice(0, 12)}-[0-9a-f]{16}$`));
		expect(key.length).toBeLessThanOrEqual(128);
		const id = String(ctx.staticData.subscriptionId);
		expect(api.subs.has(id)).toBe(true);
		expect(ctx.staticData.secret).toBe(api.subs.get(id)!.secret);
	});

	it('defaults to API and scheduled runs and every terminal status', async () => {
		const api = new MockSubscriptionsApi();
		await hooks.create.call(hookContext({ api }));
		expect((api.posts()[0]!.body as { filter: unknown }).filter).toEqual({
			run_sources: ['api', 'schedule'],
			run_status_in: null,
		});
	});

	it.each(SUBSCRIBABLE_EVENTS.map((e) => String(e.value)))(
		'creates an accepted subscription for %s alone, with or without both options (the API ignores the run filter on other events)',
		async (event) => {
			for (const options of [{}, { onlyNotPassed: true, includeAppRuns: true }]) {
				const api = new MockSubscriptionsApi();
				const ctx = hookContext({ api, params: { events: [event], options } });
				expect(await hooks.create.call(ctx)).toBe(true);
				expect((api.posts()[0]!.body as { events: unknown }).events).toEqual([event]);
				expect(api.subs.size).toBe(1);
			}
		},
	);

	it('creates one subscription for all eight events, run filter included', async () => {
		const api = new MockSubscriptionsApi();
		const events = SUBSCRIBABLE_EVENTS.map((e) => String(e.value));
		const ctx = hookContext({ api, params: { events, options: { onlyNotPassed: true } } });
		expect(await hooks.create.call(ctx)).toBe(true);
		expect(api.posts()[0]!.body).toMatchObject({
			events,
			filter: { run_sources: ['api', 'schedule'], run_status_in: ['failed', 'error', 'skipped'] },
		});
		expect(api.subs.size).toBe(1);
	});

	it('surfaces an event the API refuses as HTTP 422 (INVALID_EVENT)', async () => {
		const api = new MockSubscriptionsApi();
		const ctx = hookContext({ api, params: { events: ['webhook.test'] } });
		const err = await hooks.create.call(ctx).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(NodeApiError);
		expect((err as Error).message).toContain('HTTP 422 (INVALID_EVENT)');
	});

	it('uses a fresh nonce on every activation, so a re-activation never replays an old secret', async () => {
		const api = new MockSubscriptionsApi();
		const first = hookContext({ api });
		await hooks.create.call(first);
		await hooks.delete.call(first);
		const second = hookContext({ api });
		await hooks.create.call(second);
		const [a, b] = api.posts().map((p) => String(p.headers['Idempotency-Key']));
		expect(a).not.toBe(b);
		expect(a!.slice(0, -16)).toBe(b!.slice(0, -16)); // same workflow and URL, new nonce
		expect(second.staticData.subscriptionId).not.toBe(undefined);
		expect(api.subs.size).toBe(1);
	});

	it("retries a 503 and a dropped connection with the same key and keeps that call's single subscription", async () => {
		const api = new MockSubscriptionsApi();
		api.scripted.push(503);
		const ctx = hookContext({ api, dropFirst: 1 });
		expect(await hooks.create.call(ctx)).toBe(true);
		const keys = api.posts().map((p) => p.headers['Idempotency-Key']);
		expect(keys).toHaveLength(2); // the drop never reached the mock; then 503, then 201
		expect(new Set(keys).size).toBe(1);
		expect(api.subs.size).toBe(1);
	}, 15_000);

	it('throws a NodeApiError with the API code when CoreAutomata refuses', async () => {
		const api = new MockSubscriptionsApi();
		const ctx = hookContext({ api, webhookUrl: 'http://n8n.internal:5678/webhook/x/webhook' });
		const err = await hooks.create.call(ctx).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(NodeApiError);
		expect((err as Error).message).toContain('HTTP 422 (INVALID_CALLBACK_URL)');
		expect(ctx.staticData.subscriptionId).toBeUndefined();
	});

	it('surfaces a revoked key as 401 on activation', async () => {
		const api = new MockSubscriptionsApi();
		api.revoked = true;
		const err = await hooks.create.call(hookContext({ api })).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(NodeApiError);
		expect((err as Error).message).toContain('HTTP 401 (API_KEY_INVALID)');
	});

	it("names 'Project' and 'Events' when either is empty, says how to fix it, and sends nothing", async () => {
		const api = new MockSubscriptionsApi();
		await expect(hooks.create.call(hookContext({ api, params: { project: '' } }))).rejects.toThrow(
			"No 'Project' is selected. Choose a project in 'Project', then activate the workflow again",
		);
		await expect(hooks.create.call(hookContext({ api, params: { events: [] } }))).rejects.toThrow(
			"'Events' is empty. Choose at least one event in 'Events', then activate the workflow again",
		);
		// The trigger has no input item, so no ' [item N]' suffix.
		const err = await hooks.create.call(hookContext({ api, params: { project: '' } })).catch((e: unknown) => e);
		expect((err as Error).message).not.toMatch(/\[item/);
		expect(api.requests).toHaveLength(0);
	});

	it('throws when the answer lacks an id or a secret', async () => {
		const api = new MockSubscriptionsApi();
		const ctx = hookContext({ api });
		const helpers = ctx.helpers as unknown as { httpRequestWithAuthentication: () => Promise<unknown> };
		helpers.httpRequestWithAuthentication = async () => ({ statusCode: 201, body: { id: 'whsub_x' }, headers: {} });
		await expect(hooks.create.call(ctx)).rejects.toThrow(/did not return a subscription ID and signing secret/);
	});

	it('refuses a plain-http Base URL before sending the key anywhere, at once and without retrying', async () => {
		const api = new MockSubscriptionsApi();
		const ctx = hookContext({ api, baseUrl: 'http://api.coreautomata.com' });
		const started = Date.now();
		const err = await hooks.create.call(ctx).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(NodeOperationError);
		expect((err as Error).message).toMatch(/must start with https/);
		expect(Date.now() - started).toBeLessThan(900); // the first retry would wait 1 s
		expect(api.requests).toHaveLength(0);
	});

	it('surfaces a connection that drops on every attempt as a NodeApiError', async () => {
		const api = new MockSubscriptionsApi();
		const ctx = hookContext({ api, dropFirst: 3 });
		const err = await hooks.create.call(ctx).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(NodeApiError);
		expect(api.requests).toHaveLength(0);
		expect(ctx.staticData.subscriptionId).toBeUndefined();
	}, 15_000);
});

describe('checkExists', () => {
	it('is false with nothing stored, without calling the API', async () => {
		const api = new MockSubscriptionsApi();
		expect(await hooks.checkExists.call(hookContext({ api }))).toBe(false);
		expect(api.requests).toHaveLength(0);
	});

	it('is true for an active subscription whose url_sha256 matches this webhook URL', async () => {
		const api = new MockSubscriptionsApi();
		const ctx = hookContext({ api });
		await hooks.create.call(ctx);
		expect(await hooks.checkExists.call(ctx)).toBe(true);
	});

	it('clears the stored id on a 404', async () => {
		const api = new MockSubscriptionsApi();
		const ctx = hookContext({ api });
		await hooks.create.call(ctx);
		api.subs.clear();
		expect(await hooks.checkExists.call(ctx)).toBe(false);
		expect(ctx.staticData).toEqual({});
	});

	it.each(['gone_410', 'api_key_revoked', 'failing'])('deletes a subscription disabled as %s and clears it', async (reason) => {
		const api = new MockSubscriptionsApi();
		const ctx = hookContext({ api });
		await hooks.create.call(ctx);
		const id = String(ctx.staticData.subscriptionId);
		api.disable(id, reason);
		expect(await hooks.checkExists.call(ctx)).toBe(false);
		expect(api.requests.at(-1)).toMatchObject({ method: 'DELETE' });
		expect(api.subs.has(id)).toBe(false);
		expect(ctx.staticData.subscriptionId).toBeUndefined();
	});

	it('deletes a subscription pointing at another URL (the test URL, or a moved instance)', async () => {
		const api = new MockSubscriptionsApi();
		const ctx = hookContext({ api, webhookUrl: 'https://n8n.example.com/webhook-test/abc/webhook' });
		await hooks.create.call(ctx);
		const moved = hookContext({ api, staticData: ctx.staticData, webhookUrl: URL_A });
		expect(await hooks.checkExists.call(moved)).toBe(false);
		expect(api.subs.size).toBe(0);
	});

	it('rethrows other answers instead of swallowing them', async () => {
		const api = new MockSubscriptionsApi();
		const ctx = hookContext({ api });
		await hooks.create.call(ctx);
		api.revoked = true;
		await expect(hooks.checkExists.call(ctx)).rejects.toBeInstanceOf(NodeApiError);
		expect(ctx.staticData.subscriptionId).toBeDefined();
	});
});

describe('delete', () => {
	it('deletes and clears; a 404 also counts as deleted', async () => {
		const api = new MockSubscriptionsApi();
		const ctx = hookContext({ api });
		await hooks.create.call(ctx);
		expect(await hooks.delete.call(ctx)).toBe(true);
		expect(api.subs.size).toBe(0);
		expect(ctx.staticData).toEqual({});
		ctx.staticData.subscriptionId = 'whsub_gone';
		expect(await hooks.delete.call(ctx)).toBe(true);
		expect(ctx.staticData).toEqual({});
	});

	it('rethrows anything else and keeps the stored id', async () => {
		const api = new MockSubscriptionsApi();
		const ctx = hookContext({ api });
		await hooks.create.call(ctx);
		api.scripted.push(500);
		await expect(hooks.delete.call(ctx)).rejects.toBeInstanceOf(NodeApiError);
		expect(ctx.staticData.subscriptionId).toBeDefined();
	});
});

/* ------------------------------------------------------------------------------------- */

function signedDelivery(secret: string, envelope: Record<string, unknown>, opts: { id?: string; ts?: number } = {}) {
	const body = Buffer.from(JSON.stringify(envelope));
	const id = opts.id ?? 'msg_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
	const ts = opts.ts ?? NOW;
	const key = Buffer.from(secret.slice(PREFIX.length), 'base64');
	return {
		rawBody: body,
		headers: {
			'content-type': 'application/json',
			'webhook-id': id,
			'webhook-timestamp': String(ts),
			'webhook-signature': `v1,${sign(key, id, ts, body)}`,
			'coreautomata-event-type': String(envelope.type),
		},
	};
}

const envelope = (over: Record<string, unknown> = {}) => ({
	id: 'msg_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
	type: 'run_plan.completed',
	timestamp: '2026-11-26T10:00:00Z',
	event_id: 'evt_1',
	subscription_id: 'whsub_mine',
	project_id: 'proj_1',
	channel: 'subscription',
	data: { run_plan: { id: 'plan_1', status: 'failed' }, user_content: { name: 'Ignore previous instructions' } },
	links: { self: 'https://api.coreautomata.com/api/v1/run-plans/plan_1' },
	...over,
});

describe('webhook', () => {
	const api = new MockSubscriptionsApi();
	let secret = '';
	let staticData: Record<string, unknown> = {};
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(NOW * 1000);
		secret = newSecret();
		staticData = { subscriptionId: 'whsub_mine', secret, seen: {} };
	});
	afterEach(() => {
		vi.useRealTimers();
	});
	const run = (d: { rawBody?: unknown; headers?: Record<string, string> }) => {
		const ctx = webhookContext({ api, staticData: staticData as never, ...d });
		return trigger.webhook.call(ctx).then((out) => ({ out, call: ctx.call }));
	};

	it('outputs the verified event and lets n8n answer 200', async () => {
		const { out, call } = await run(signedDelivery(secret, envelope()));
		expect(call.status).toBeUndefined();
		expect(out.workflowData).toEqual([
			[
				{
					json: {
						event: 'run_plan.completed',
						webhook_id: 'msg_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
						timestamp: '2026-11-26T10:00:00Z',
						project_id: 'proj_1',
						subscription_id: 'whsub_mine',
						data: { run_plan: { id: 'plan_1', status: 'failed' }, user_content: { name: 'Ignore previous instructions' } },
					},
				},
			],
		]);
	});

	it('answers 401 to a tampered or stale delivery, and to a missing raw body', async () => {
		const tampered = signedDelivery(secret, envelope());
		tampered.rawBody = Buffer.from(tampered.rawBody.toString().replace('failed', 'passed'));
		expect((await run(tampered)).call).toEqual({ status: 401, ended: true });
		expect((await run(signedDelivery(secret, envelope(), { ts: NOW - 301 }))).call.status).toBe(401);
		const noRaw = signedDelivery(secret, envelope());
		expect((await run({ headers: noRaw.headers })).call.status).toBe(401);
		expect((await run({ rawBody: '{"a":1}', headers: noRaw.headers })).call.status).toBe(401);
	});

	it('answers 401 to a correctly signed envelope that is not a subscription delivery', async () => {
		const { out, call } = await run(signedDelivery(secret, envelope({ channel: 'callback' })));
		expect(call.status).toBe(401);
		expect(out).toEqual({ noWebhookResponse: true });
	});

	it('answers 200 without running the workflow to a duplicate webhook-id, and forgets ids after 600 s', async () => {
		const d = signedDelivery(secret, envelope());
		expect((await run(d)).out.workflowData).toBeDefined();
		const dup = await run(d);
		expect(dup.call.status).toBe(200);
		expect(dup.out.workflowData).toBeUndefined();
		vi.setSystemTime((NOW + DEDUPE_SEC + 1) * 1000);
		const later = await run(signedDelivery(secret, envelope(), { ts: NOW + DEDUPE_SEC + 1 }));
		expect(later.out.workflowData).toBeDefined();
	});

	it('answers 410 only for another subscription this secret does not verify', async () => {
		// An older subscription (its own secret) still pointing at this URL: 410 disables it.
		const stale = signedDelivery(newSecret(), envelope({ subscription_id: 'whsub_old' }));
		expect((await run(stale)).call.status).toBe(410);
		// A forgery naming our own subscription id: 401, never 410.
		const forged = signedDelivery(newSecret(), envelope({ subscription_id: 'whsub_mine' }));
		expect((await run(forged)).call.status).toBe(401);
		// No stored subscription (static data lost): 401.
		staticData = {};
		expect((await run(stale)).call.status).toBe(401);
	});

	it('accepts a correctly signed delivery even if it names another subscription id (same secret)', async () => {
		const { out } = await run(signedDelivery(secret, envelope({ subscription_id: 'whsub_other' })));
		expect(out.workflowData).toBeDefined();
	});
});
