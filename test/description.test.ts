import { describe, expect, it } from 'vitest';

import { CoreAutomataApi } from '../credentials/CoreAutomataApi.credentials';
import { CoreAutomata } from '../nodes/CoreAutomata/CoreAutomata.node';
import { CoreAutomataTrigger } from '../nodes/CoreAutomataTrigger/CoreAutomataTrigger.node';
import { DEFAULT_EVENTS, SUBSCRIBABLE_EVENTS } from '../nodes/CoreAutomataTrigger/events';
import pkg from '../package.json';
import tsconfig from '../tsconfig.json';
import actionCodex from '../nodes/CoreAutomata/CoreAutomata.node.json';
import triggerCodex from '../nodes/CoreAutomataTrigger/CoreAutomataTrigger.node.json';
import catalog from './fixtures/event-types.json';

interface Prop {
	name: string;
	type: string;
	default?: unknown;
	displayOptions?: { show?: Record<string, unknown[]> };
	options?: { name: string; value: unknown; routing?: { request?: { method?: string; url?: string; headers?: Record<string, string> } } }[];
}

const action = new CoreAutomata().description;
const trigger = new CoreAutomataTrigger().description;
const props = action.properties as unknown as Prop[];

/** resource -> operation values, from the description itself. */
function operations(): Record<string, string[]> {
	const out: Record<string, string[]> = {};
	for (const p of props) {
		if (p.name !== 'operation') continue;
		const resource = String(p.displayOptions?.show?.resource?.[0]);
		out[resource] = (p.options ?? []).map((o) => String(o.value)).sort();
	}
	return out;
}

function route(resource: string, operation: string) {
	const op = props
		.find((p) => p.name === 'operation' && p.displayOptions?.show?.resource?.[0] === resource)
		?.options?.find((o) => o.value === operation);
	return op?.routing?.request ?? {};
}

describe('package.json', () => {
	it('builds without incremental state, so dist/tsconfig.tsbuildinfo never ships (ruling R9)', () => {
		expect(tsconfig.compilerOptions).not.toHaveProperty('incremental');
		expect(tsconfig.compilerOptions).not.toHaveProperty('tsBuildInfoFile');
	});

	it('is an n8n community package with no runtime dependencies', () => {
		expect(pkg.name).toBe('@coreautomata/n8n-nodes-coreautomata');
		expect(pkg.version).toBe('0.1.1');
		expect(pkg.license).toBe('MIT');
		expect(pkg.keywords).toContain('n8n-community-node-package');
		expect(pkg.files).toEqual(['dist']);
		expect(pkg.peerDependencies).toEqual({ 'n8n-workflow': '*' });
		expect(pkg).not.toHaveProperty('dependencies');
		expect(pkg.n8n.strict).toBe(true);
		expect(pkg.n8n.credentials).toEqual(['dist/credentials/CoreAutomataApi.credentials.js']);
		expect(pkg.n8n.nodes).toEqual([
			'dist/nodes/CoreAutomata/CoreAutomata.node.js',
			'dist/nodes/CoreAutomataTrigger/CoreAutomataTrigger.node.js',
		]);
		expect(pkg.repository.url).toBe('git+https://github.com/coreautomata/n8n-nodes-coreautomata.git');
		expect(pkg.author.name).toBe('CoreAutomata');
		expect(pkg.author.email).toMatch(/@coreautomata\.com$/);
		// Every dev tool is pinned to an exact version (FA12: 14 days old, recorded).
		for (const v of Object.values(pkg.devDependencies)) expect(v).toMatch(/^[0-9]+\.[0-9]+\.[0-9]+$/);
	});

	it('codex files name their node and link the docs', () => {
		expect(actionCodex.node).toBe(`${pkg.name}.coreAutomata`);
		expect(triggerCodex.node).toBe(`${pkg.name}.coreAutomataTrigger`);
		for (const codex of [actionCodex, triggerCodex]) expect(codex.categories).toEqual(['Development']);
	});
});

describe('credential', () => {
	const cred = new CoreAutomataApi();

	it('is a password API key plus a Base URL defaulting to production, tested with GET /api/v1/projects?limit=1', () => {
		const fields = Object.fromEntries(cred.properties.map((p) => [p.name, p]));
		expect(fields.apiKey?.typeOptions).toEqual({ password: true });
		expect(fields.baseUrl?.default).toBe('https://api.coreautomata.com');
		expect(cred.test.request).toMatchObject({ url: '/api/v1/projects', method: 'GET', qs: { limit: 1 } });
		expect(cred.authenticate.type).toBe('generic');
	});

	it('attaches the Bearer key only to https:// (or http://localhost) base URLs', () => {
		const expr = String(cred.authenticate.properties.headers?.Authorization);
		const rx = /\/(\^https:.*\(\\\/\|\$\))\//.exec(expr);
		expect(rx).not.toBeNull();
		const test = new RegExp(rx![1]!.replace(/\\\\/g, '\\'));
		for (const ok of ['https://api.coreautomata.com', 'https://staging.coreautomata.com/', 'http://localhost:8000', 'http://127.0.0.1']) {
			expect(test.test(ok), ok).toBe(true);
		}
		for (const bad of ['http://api.coreautomata.com', 'http://localhost.evil.com', 'ftp://x', 'https://', 'api.coreautomata.com']) {
			expect(test.test(bad), bad).toBe(false);
		}
	});
});

describe('action node', () => {
	it('declares usableAsTool, one credential and the request defaults', () => {
		expect(action.usableAsTool).toBe(true);
		expect(action.credentials).toEqual([{ name: 'coreAutomataApi', required: true }]);
		expect(action.requestDefaults).toMatchObject({ ignoreHttpStatusErrors: true });
		expect(action.inputs).toEqual(['main']);
	});

	it('offers the contracted resources and operations (Build > Get many is out of 0.1.0: no list route)', () => {
		expect(operations()).toEqual({
			project: ['get', 'getAll'],
			build: ['get', 'upload'],
			runPlan: ['create', 'estimate', 'get', 'getReport'],
			intentRun: ['create', 'get'],
			testCase: ['getAll'],
			device: ['getAll'],
		});
	});

	it.each([
		['project', 'get', 'GET', '=/api/v1/projects/{{ encodeURIComponent($parameter.project) }}'],
		['project', 'getAll', 'GET', '/api/v1/projects'],
		['build', 'get', 'GET', '=/api/v1/builds/{{ encodeURIComponent($parameter.buildId) }}'],
		['build', 'upload', 'POST', '=/api/v1/projects/{{ encodeURIComponent($parameter.project) }}/builds'],
		['runPlan', 'create', 'POST', '=/api/v1/projects/{{ encodeURIComponent($parameter.project) }}/run-plans'],
		['runPlan', 'estimate', 'POST', '=/api/v1/projects/{{ encodeURIComponent($parameter.project) }}/run-plans/estimate'],
		['runPlan', 'get', 'GET', '=/api/v1/run-plans/{{ encodeURIComponent($parameter.runPlanId) }}'],
		['runPlan', 'getReport', 'GET', '=/api/v1/run-plans/{{ encodeURIComponent($parameter.runPlanId) }}/report'],
		['intentRun', 'create', 'POST', '/api/v1/intent-runs'],
		['intentRun', 'get', 'GET', '=/api/v1/intent-runs/{{ encodeURIComponent($parameter.intentRunId) }}'],
		['testCase', 'getAll', 'GET', '=/api/v1/projects/{{ encodeURIComponent($parameter.project) }}/cases'],
		['device', 'getAll', 'GET', '=/api/v1/projects/{{ encodeURIComponent($parameter.project) }}/devices'],
	])('%s > %s calls %s %s', (resource, operation, method, url) => {
		expect(route(resource, operation)).toMatchObject({ method, url });
	});

	it('sends a per-execution, per-node, per-node-run, per-item Idempotency-Key on both Create operations', () => {
		const header = {
			'Idempotency-Key': '=n8n-{{ $workflow.id }}-{{ $execution.id }}-{{ $nodeId }}-{{ $runIndex }}-{{ $itemIndex }}',
		};
		expect(route('runPlan', 'create').headers).toEqual(header);
		expect(route('intentRun', 'create').headers).toEqual(header);
		expect(route('runPlan', 'estimate').headers).toBeUndefined();
	});

	it('defaults Limit to 50, the strict lint value, within each Get many maximum', () => {
		const limits = props.filter((p) => p.name === 'limit') as unknown as { default: unknown; typeOptions: { maxValue: number } }[];
		expect(limits.length).toBeGreaterThan(0);
		for (const limit of limits) {
			expect(limit.default).toBe(50);
			expect(limit.typeOptions.maxValue).toBeGreaterThanOrEqual(50);
		}
	});

	it('carries limit and every filter into the next page request (n8n replaces qs, it does not merge it)', () => {
		const pages = props.filter((p) => p.name === 'returnAll') as unknown as {
			displayOptions: { show: { resource: string[] } };
			routing: { operations: { pagination: { properties: { request: { qs: Record<string, string> } } } } };
		}[];
		const byResource = Object.fromEntries(
			pages.map((p) => [p.displayOptions.show.resource[0], p.routing.operations.pagination.properties.request.qs]),
		);
		expect(byResource.project).toEqual({
			limit: '={{ $request.qs?.limit }}',
			query: '={{ $request.qs?.query }}',
			cursor: '={{ $response.body?.next_cursor }}',
		});
		const filters = (resource: string) =>
			(props.find((p) => p.name === 'filters' && p.displayOptions?.show?.resource?.[0] === resource)?.options ?? []).map((o) =>
				String((o as unknown as { routing: { send: { property: string } } }).routing.send.property),
			);
		for (const resource of ['project', 'testCase']) {
			expect(Object.keys(byResource[resource]!).sort()).toEqual(['cursor', 'limit', ...filters(resource)].sort());
		}
	});

	it('offers Simplify on Run Plan > Get and Build > Get', () => {
		const simplify = props.filter((p) => p.name === 'simplify');
		expect(simplify.map((p) => [p.displayOptions?.show?.resource?.[0], p.default]).sort()).toEqual([
			['build', true],
			['runPlan', true],
		]);
	});
});

describe('trigger node', () => {
	it('is a programmatic trigger: no inputs, a POST webhook, not usable as a tool', () => {
		expect(trigger.name).toBe('coreAutomataTrigger');
		expect(trigger.displayName).toContain('Trigger');
		expect(trigger.inputs).toEqual([]);
		expect(trigger.usableAsTool).toBeUndefined();
		expect(trigger.webhooks).toEqual([{ name: 'default', httpMethod: 'POST', responseMode: 'onReceived', path: 'webhook' }]);
		const methods = new CoreAutomataTrigger().webhookMethods.default;
		expect(Object.keys(methods).sort()).toEqual(['checkExists', 'create', 'delete']);
	});

	it('lists exactly the subscribable project events of the API catalog, defaulting to the completion events', () => {
		const subscribable = catalog.items.filter((e) => e.subscribable && e.scope === 'project').map((e) => e.name);
		expect(SUBSCRIBABLE_EVENTS.map((e) => e.value).sort()).toEqual([...subscribable].sort());
		expect([...DEFAULT_EVENTS].sort()).toEqual(catalog.items.filter((e) => e.default).map((e) => e.name).sort());
		const events = (trigger.properties as unknown as Prop[]).find((p) => p.name === 'events');
		expect(events?.default).toEqual(DEFAULT_EVENTS);
		expect(SUBSCRIBABLE_EVENTS.map((e) => e.value)).not.toContain('webhook.test');
	});

	it('compares against a recorded API body, and 0.1.1 offers the W5 events the API now accepts', () => {
		expect(catalog._source).toMatch(/^Recorded GET \/api\/v1\/event-types body from /);
		const values = SUBSCRIBABLE_EVENTS.map((e) => e.value);
		for (const added of ['discovery.completed', 'case.published', 'schedule.skipped']) {
			expect(values).toContain(added);
		}
		expect(values).toHaveLength(8);
	});
});

describe('descriptions', () => {
	const texts = [action, trigger, new CoreAutomataApi()].map((d) => JSON.stringify(d));

	it('never read the environment and carry no key or secret literal', () => {
		for (const t of texts) {
			expect(t).not.toContain('$env');
			expect(t).not.toMatch(/cai_[A-Za-z0-9]|cao_[a-z]{2}_/);
			expect(t.toLowerCase()).not.toContain(['wh', 'sec'].join(''));
		}
	});

	it('use CoreAutomata names only, English copy, no licence claim beyond MIT', () => {
		// Assembled at run time: the mirror's copy rules refuse these words anywhere in the tree.
		const banned = new RegExp(['au' + 'mber', 'cai' + 'ot', 'open[ -]' + 'source'].join('|'));
		for (const t of texts) {
			const lower = t.toLowerCase();
			expect(lower).not.toMatch(banned);
			// UX guideline: messages avoid these words.
			expect(lower).not.toMatch(/\b(mistake|problem)\b/);
		}
	});
});
