import { createHash, randomBytes } from 'node:crypto';

import catalog from './fixtures/event-types.json';

/**
 * In-memory stand-in for the Phase 3 subscriptions API (contract section 4.2): the routes the
 * trigger calls, the Subscription shape, and the idempotent-create rules (D18) that matter to
 * n8n (same key + same body + untouched row = replay with the same secret). Events and filter
 * are checked as the API checks them: events against the recorded catalog, the filter on its own
 * (it never depends on the events; the API applies it to run events only).
 */

export interface Recorded {
	method: string;
	url: string;
	headers: Record<string, unknown>;
	body: unknown;
}

export interface MockResponse {
	statusCode: number;
	body: unknown;
	headers: Record<string, unknown>;
}

interface Subscription {
	id: string;
	project_id: string;
	kind: string;
	origin: string;
	url: string;
	url_host: string;
	url_sha256: string;
	events: string[];
	filter: Record<string, unknown>;
	user_content: { description: string | null };
	status: 'active' | 'disabled';
	disabled_reason: string | null;
	secret: string;
	idempotency_key: string | null;
	body_hash: string;
	revision: number;
}

const PREFIX = ['wh', 'sec_'].join('');
const SUBSCRIBABLE = new Set(catalog.items.filter((e) => e.subscribable).map((e) => e.name));
const FILTER_VALUES: Record<string, readonly unknown[]> = {
	run_sources: ['api', 'schedule', 'ui'],
	run_status_in: ['cancelled', 'error', 'failed', 'passed', 'skipped'],
};
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

export function newSecret(): string {
	return PREFIX + randomBytes(32).toString('base64');
}

export class MockSubscriptionsApi {
	readonly baseUrl = 'https://api.coreautomata.test';

	readonly requests: Recorded[] = [];

	readonly subs = new Map<string, Subscription>();

	/** Statuses to answer instead of handling, consumed one per request (e.g. 503 then normal). */
	readonly scripted: number[] = [];

	/** When true every call answers 401 (the key was revoked). */
	revoked = false;

	handle(method: string, url: string, headers: Record<string, unknown>, body: unknown): MockResponse {
		this.requests.push({ method, url, headers, body });
		const next = this.scripted.shift();
		if (next !== undefined) return this.reply(next, { detail: { code: 'SCRIPTED', message: 'Scripted answer.' } });
		if (this.revoked) return this.reply(401, { detail: { code: 'API_KEY_INVALID', message: 'Invalid API key.' } });
		const path = url.startsWith(this.baseUrl) ? url.slice(this.baseUrl.length) : url;
		const item = /^\/api\/v1\/webhook-subscriptions\/([^/?]+)$/.exec(path);
		if (method === 'POST' && path === '/api/v1/webhook-subscriptions') return this.create(headers, body);
		if (item) {
			const id = decodeURIComponent(item[1] ?? '');
			const sub = this.subs.get(id);
			if (!sub) return this.reply(404, { detail: { code: 'SUBSCRIPTION_NOT_FOUND', message: 'Subscription not found.' } });
			if (method === 'GET') return this.reply(200, this.view(sub));
			if (method === 'DELETE') {
				this.subs.delete(id);
				return { statusCode: 204, body: '', headers: {} };
			}
		}
		return this.reply(404, { detail: { code: 'NOT_FOUND', message: 'Not found.' } });
	}

	/** Disable a subscription as the backend would after a 410 or a key revoke. */
	disable(id: string, reason: string): void {
		const sub = this.subs.get(id);
		if (sub) {
			sub.status = 'disabled';
			sub.disabled_reason = reason;
			sub.idempotency_key = null;
		}
	}

	posts(): Recorded[] {
		return this.requests.filter((r) => r.method === 'POST');
	}

	private create(headers: Record<string, unknown>, body: unknown): MockResponse {
		const b = (body ?? {}) as Record<string, unknown>;
		const url = String(b.url ?? '');
		if (!/^https:\/\//.test(url)) {
			return this.reply(422, { detail: { code: 'INVALID_CALLBACK_URL', message: 'URL refused.', reason: 'https_required' } });
		}
		const events = Array.isArray(b.events) ? (b.events as unknown[]) : [];
		if (!events.length || events.some((e) => typeof e !== 'string' || !SUBSCRIBABLE.has(e))) {
			return this.reply(422, { detail: { code: 'INVALID_EVENT', message: 'Unknown or non-subscribable event name.' } });
		}
		const filter = (b.filter ?? {}) as Record<string, unknown>;
		for (const [name, value] of Object.entries(filter)) {
			const allowed = FILTER_VALUES[name];
			const ok =
				name === 'include_failure_text'
					? value === null || typeof value === 'boolean'
					: allowed !== undefined &&
						(value === null || (Array.isArray(value) && value.length > 0 && value.every((v) => allowed.includes(v))));
			if (!ok) return this.reply(422, { detail: { code: 'INVALID_FILTER', message: 'Filter refused.' } });
		}
		const key = typeof headers['Idempotency-Key'] === 'string' ? (headers['Idempotency-Key'] as string) : null;
		const bodyHash = sha256(JSON.stringify(b));
		if (key) {
			const prior = [...this.subs.values()].find((s) => s.idempotency_key === key);
			if (prior) {
				if (prior.body_hash !== bodyHash) {
					return this.reply(409, { detail: { code: 'IDEMPOTENCY_KEY_REUSED', message: 'Key reused.' } });
				}
				if (prior.status === 'active' && prior.revision === 0) {
					return this.reply(200, { ...this.view(prior), url: prior.url, secret: prior.secret });
				}
			}
		}
		const sub: Subscription = {
			id: `whsub_${randomBytes(16).toString('hex')}`,
			project_id: String(b.project_id ?? ''),
			kind: String(b.kind ?? 'webhook'),
			origin: String(b.source ?? 'api'),
			url,
			url_host: new URL(url).host,
			url_sha256: sha256(url.trim()),
			events: (b.events as string[]) ?? [],
			filter: (b.filter as Record<string, unknown>) ?? {},
			user_content: { description: typeof b.description === 'string' ? b.description : null },
			status: 'active',
			disabled_reason: null,
			secret: newSecret(),
			idempotency_key: key,
			body_hash: bodyHash,
			revision: 0,
		};
		this.subs.set(sub.id, sub);
		return this.reply(201, { ...this.view(sub), url: sub.url, secret: sub.secret });
	}

	private view(sub: Subscription): Record<string, unknown> {
		return {
			id: sub.id,
			project_id: sub.project_id,
			kind: sub.kind,
			origin: sub.origin,
			url_host: sub.url_host,
			url_hint: '/hook…0000',
			url_sha256: sub.url_sha256,
			events: sub.events,
			filter: sub.filter,
			user_content: sub.user_content,
			status: sub.status,
			disabled_reason: sub.disabled_reason,
			disabled_at: sub.status === 'disabled' ? '2026-11-26T10:00:00Z' : null,
			has_previous_secret: false,
			created_by: { kind: 'api_key', api_key_id: 'key_test' },
		};
	}

	private reply(statusCode: number, body: unknown): MockResponse {
		return { statusCode, body, headers: { 'content-type': 'application/json' } };
	}
}
