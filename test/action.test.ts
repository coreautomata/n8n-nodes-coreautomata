import { NodeApiError, NodeOperationError, type IDataObject, type IExecuteSingleFunctions } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import {
	apiError,
	checkBaseUrl,
	errorDetail,
	isAllowedBaseUrl,
	throwOnApiError,
} from '../nodes/CoreAutomata/GenericFunctions';
import { deviceLabel, getDevices, getProjects } from '../nodes/CoreAutomata/listSearch';
import {
	BUILD_OUTPUT,
	RUN_PLAN_OUTPUT,
	buildUploadBody,
	intentRunBody,
	outputBuild,
	outputRunPlan,
	runPlanBody,
	runPlanBodyFrom,
	selectableFields,
	shapeOutput,
} from '../nodes/CoreAutomata/routing';
import { NODE } from './context';

/** A fake IExecuteSingleFunctions for the declarative preSend / postReceive functions. */
function single(params: IDataObject, extra: Partial<Record<string, unknown>> = {}): IExecuteSingleFunctions {
	return {
		getNode: () => NODE,
		getItemIndex: () => (typeof params.__itemIndex === 'number' ? params.__itemIndex : 0),
		getNodeParameter: (name: string, fallback?: unknown) => (name in params ? params[name] : fallback),
		getCredentials: async () => ({ apiKey: 'test-key-not-real', baseUrl: params.__baseUrl ?? 'https://api.coreautomata.com' }),
		helpers: {},
		...extra,
	} as unknown as IExecuteSingleFunctions;
}

const request = () => ({ url: '/x', method: 'POST' as const });

describe('Run Plan body', () => {
	it('maps each target and the additional fields to the REST body', () => {
		expect(runPlanBodyFrom('tags', { tags: 'smoke, Checkout ,' }, {})).toEqual({
			target_kind: 'cases',
			tags: ['smoke', 'Checkout'],
			device_ids: 'auto',
		});
		expect(runPlanBodyFrom('cases', { caseIds: 'c1\nc2' }, { deviceIds: 'd1,d2' })).toEqual({
			target_kind: 'cases',
			tcms_case_ids: ['c1', 'c2'],
			device_ids: ['d1', 'd2'],
		});
		expect(runPlanBodyFrom('folder', { folder: ' /Checkout ' }, {})).toMatchObject({ folder: '/Checkout' });
		expect(
			runPlanBodyFrom(
				'smoke',
				{},
				{
					buildId: 'b1',
					name: 'Nightly',
					callbackUrl: 'https://hooks.example.com/x',
					maxAgentActions: 50,
					recordVideo: true,
					stopOnFailure: false,
					installBuild: true,
				},
			),
		).toEqual({
			target_kind: 'cases',
			smoke: true,
			device_ids: 'auto',
			build_id: 'b1',
			name: 'Nightly',
			callback_url: 'https://hooks.example.com/x',
			max_agent_actions: 50,
			record_video: true,
			stop_on_failure: false,
			install_build: true,
		});
	});

	it('preSend sets the body and refuses an empty tag or case list', async () => {
		const out = await runPlanBody.call(single({ target: 'tags', tags: 'smoke', additionalFields: {} }), request());
		expect(out.body).toEqual({ target_kind: 'cases', tags: ['smoke'], device_ids: 'auto' });
		await expect(runPlanBody.call(single({ target: 'tags', tags: ' , ' }), request())).rejects.toBeInstanceOf(NodeOperationError);
		await expect(runPlanBody.call(single({ target: 'cases', caseIds: '' }), request())).rejects.toThrow(/at least one library case ID/);
		await expect(runPlanBody.call(single({ target: 'folder', folder: ' ' }), request())).rejects.toThrow(/'Folder' is empty/);
	});
});

describe('Intent Run body', () => {
	it('builds project, device, intents (with title and assert) and stop_on_failure', async () => {
		const out = await intentRunBody.call(
			single({
				project: 'proj_1',
				// The fake hands back the value n8n's extractValue would: the plain device ID.
				deviceId: ' dev_1 ',
				stopOnFailure: true,
				intents: {
					intent: [
						{ intent: 'Log in and open the cart', title: 'Cart', assert: 'The cart is empty' },
						{ intent: '  ', title: 'ignored' },
						{ intent: 'Open settings', title: '', assert: '' },
					],
				},
			}),
			request(),
		);
		expect(out.body).toEqual({
			project_id: 'proj_1',
			device_id: 'dev_1',
			intents: [
				{ intent: 'Log in and open the cart', title: 'Cart', assert: 'The cart is empty' },
				{ intent: 'Open settings' },
			],
			stop_on_failure: true,
		});
		await expect(intentRunBody.call(single({ deviceId: 'dev_1', intents: {} }), request())).rejects.toThrow(/at least one intent/);
	});

	it('reads Device ID with extractValue, so the resource locator still sends the plain ID', async () => {
		const asked: unknown[] = [];
		const ctx = single(
			{},
			{
				getNodeParameter: (name: string, fallback?: unknown, options?: { extractValue?: boolean }) => {
					asked.push([name, options]);
					if (name === 'deviceId') return options?.extractValue ? 'dev_9' : { __rl: true, mode: 'list', value: 'dev_9' };
					if (name === 'project') return 'proj_1';
					if (name === 'intents') return { intent: [{ intent: 'Open settings' }] };
					return fallback;
				},
			},
		);
		const out = await intentRunBody.call(ctx, request());
		expect((out.body as IDataObject).device_id).toBe('dev_9');
		expect(asked).toContainEqual(['deviceId', { extractValue: true }]);
	});
});

describe('Build Upload body (multipart spike)', () => {
	it('sends a spec FormData with the binary as "file" and carry_from', async () => {
		const bytes = Buffer.from('PK\u0003\u0004 fake apk bytes');
		const ctx = single(
			{ binaryPropertyName: 'data', carryFrom: 'none' },
			{
				helpers: {
					assertBinaryData: (name: string) => {
						expect(name).toBe('data');
						return { data: '', mimeType: 'application/vnd.android.package-archive', fileName: 'app-release.apk' };
					},
					getBinaryDataBuffer: async () => bytes,
				},
			},
		);
		const out = await buildUploadBody.call(ctx, request());
		const form = out.body as FormData;
		expect(form).toBeInstanceOf(FormData);
		const file = form.get('file') as File;
		expect(file.name).toBe('app-release.apk');
		expect(file.type).toBe('application/vnd.android.package-archive');
		expect(Buffer.from(await file.arrayBuffer()).equals(bytes)).toBe(true);
		expect(form.get('carry_from')).toBe('none');
		// The same multipart a server sees (what axios serialises from a spec FormData).
		const encoded = await new Response(form).text();
		expect(encoded).toContain('name="file"; filename="app-release.apk"');
		expect(encoded).toContain('name="carry_from"');
	});
});

describe('errors', () => {
	it('reads both CoreAutomata error shapes', () => {
		expect(errorDetail({ detail: { code: 'NO_RUNNABLE_ITEMS', message: 'Nothing to run.' } })).toEqual({
			code: 'NO_RUNNABLE_ITEMS',
			message: 'Nothing to run.',
		});
		expect(errorDetail({ detail: 'Intent run not found' })).toEqual({ code: '', message: 'Intent run not found' });
		expect(errorDetail({ detail: [{ loc: ['body'], msg: 'x' }] }).code).toBe('VALIDATION');
		expect(errorDetail('oops')).toEqual({ code: '', message: '' });
	});

	it('wraps a non-2xx answer in a NodeApiError carrying detail.code and the status', () => {
		const err = apiError(NODE as never, { statusCode: 403, body: { detail: { code: 'DEVICE_MINUTES_EXCEEDED', message: 'Monthly device minutes are used up.' } } });
		expect(err).toBeInstanceOf(NodeApiError);
		expect(err.message).toBe('CoreAutomata answered HTTP 403 (DEVICE_MINUTES_EXCEEDED): Monthly device minutes are used up.');
		expect(err.httpCode).toBe('403');
		expect(String(err.description)).toMatch(/device-minute cap/);
		const scope = apiError(NODE as never, { statusCode: 403, body: { detail: { code: 'API_KEY_SCOPE', message: 'x' } } });
		expect(String(scope.description)).toMatch(/scope/);
		const other = apiError(NODE as never, { statusCode: 403, body: { detail: 'Forbidden' } });
		expect(other.message).toBe('CoreAutomata answered HTTP 403: Forbidden');
		expect(String(other.description)).toMatch(/allow-list/);
	});

	it('postReceive passes 2xx items through and throws on 4xx/5xx', async () => {
		const items = [{ json: { id: 'p1' } }];
		await expect(throwOnApiError.call(single({}), items, { statusCode: 200, body: {}, headers: {} })).resolves.toBe(items);
		await expect(
			throwOnApiError.call(single({}), items, { statusCode: 422, body: { detail: { code: 'INVALID_TARGET', message: 'x' } }, headers: {} }),
		).rejects.toThrow(/HTTP 422 \(INVALID_TARGET\)/);
	});
});

describe('Base URL rule', () => {
	it('allows https and localhost http only', () => {
		expect(isAllowedBaseUrl('https://api.coreautomata.com')).toBe(true);
		expect(isAllowedBaseUrl('http://localhost:18766')).toBe(true);
		expect(isAllowedBaseUrl('http://127.0.0.1:8000/')).toBe(true);
		expect(isAllowedBaseUrl('http://api.coreautomata.com')).toBe(false);
		expect(isAllowedBaseUrl('http://localhost.evil.com')).toBe(false);
	});

	it('preSend refuses a plain-http Base URL before the request is made', async () => {
		await expect(checkBaseUrl.call(single({}), request())).resolves.toEqual(request());
		await expect(checkBaseUrl.call(single({ __baseUrl: 'http://api.coreautomata.com' }), request())).rejects.toThrow(
			/must start with https/,
		);
	});
});

describe('Output', () => {
	const plan: IDataObject = {
		id: 'p',
		project_id: 'proj_1',
		job_id: 'b1',
		name: 'Nightly',
		status: 'failed',
		reason: null,
		source: 'api',
		created_at: '2026-11-27T10:00:00Z',
		started_at: '2026-11-27T10:00:05Z',
		finished_at: '2026-11-27T10:09:00Z',
		board_url: 'https://app.coreautomata.com/projects/proj_1/runs/r1',
		summary: { total: 12, queued: 0, running: 0, passed: 10, failed: 2, flaky: 0, skipped: 0, cancelled: 0 },
		items: [{}],
		callback_url: null,
		record_video: false,
		charged_agent_actions: 40,
	};
	const build: IDataObject = {
		build_id: 'b',
		project_id: 'proj_1',
		platform: 'android',
		package_id: 'com.example',
		status: 'ready',
		analysis_state: 'ready',
		screen_count: 14,
		edge_count: 30,
		coverage_percent: 81.5,
		case_count: 9,
		next_step: { code: 'NEEDS_DISCOVERY', board_url: 'https://app.coreautomata.com/b' },
		user_content: { label: 'app-release.apk' },
		app_content: { error: null },
		board_url: 'https://app.coreautomata.com/builds/b',
	};

	it('Simplified keeps at most 10 fields, most used first, with nested counts flattened', () => {
		for (const shape of [RUN_PLAN_OUTPUT, BUILD_OUTPUT]) {
			expect(shape.simplified.length).toBeLessThanOrEqual(10);
			expect(shape.simplified[0]![0]).toBe(shape.idField);
			expect(shape.simplified[1]![0]).toBe('status');
		}
		expect(shapeOutput(plan, RUN_PLAN_OUTPUT, 'simplified')).toEqual({
			id: 'p',
			status: 'failed',
			name: 'Nightly',
			summary_total: 12,
			summary_passed: 10,
			summary_failed: 2,
			reason: null,
			created_at: '2026-11-27T10:00:00Z',
			finished_at: '2026-11-27T10:09:00Z',
			board_url: 'https://app.coreautomata.com/projects/proj_1/runs/r1',
		});
		const simple = shapeOutput(build, BUILD_OUTPUT, 'simplified');
		expect(Object.keys(simple)).toHaveLength(10);
		expect(simple).toMatchObject({ build_id: 'b', status: 'ready', next_step_code: 'NEEDS_DISCOVERY', case_count: 9 });
		expect(simple).not.toHaveProperty('next_step');
		// Every flattened value is plain: no nested object survives Simplified.
		for (const value of Object.values(simple)) expect(typeof value === 'object' && value !== null).toBe(false);
	});

	it('Simplified gives every item the same keys, null where the response has no value', () => {
		expect(shapeOutput({ build_id: 'b', status: 'uploaded', next_step: null }, BUILD_OUTPUT, 'simplified')).toEqual({
			build_id: 'b',
			status: 'uploaded',
			analysis_state: null,
			next_step_code: null,
			platform: null,
			screen_count: null,
			case_count: null,
			coverage_percent: null,
			board_url: null,
			project_id: null,
		});
	});

	it('Raw returns the response untouched', () => {
		expect(shapeOutput(plan, RUN_PLAN_OUTPUT, 'raw')).toBe(plan);
	});

	it('Selected Fields always includes the ID and accepts raw and flattened field names', () => {
		expect(shapeOutput(plan, RUN_PLAN_OUTPUT, 'selected', ['status', 'summary_failed', 'charged_agent_actions'])).toEqual({
			id: 'p',
			status: 'failed',
			summary_failed: 2,
			charged_agent_actions: 40,
		});
		expect(shapeOutput(plan, RUN_PLAN_OUTPUT, 'selected', [])).toEqual({ id: 'p' });
		expect(shapeOutput(plan, RUN_PLAN_OUTPUT, 'selected', ['id', 'summary'])).toEqual({ id: 'p', summary: plan.summary });
		expect(shapeOutput(build, BUILD_OUTPUT, 'selected', ['package_id'])).toEqual({ build_id: 'b', package_id: 'com.example' });
	});

	it('Selected Fields gives every item the same columns, null when the response has no value', () => {
		expect(shapeOutput({ id: 'p', status: 'queued' }, RUN_PLAN_OUTPUT, 'selected', ['items', 'tcms_run_url', 'status'])).toEqual({
			id: 'p',
			items: null,
			tcms_run_url: null,
			status: 'queued',
		});
	});

	it("offers every raw and flattened field in 'Fields', sorted, without the ID", () => {
		const fields = selectableFields(RUN_PLAN_OUTPUT);
		expect(fields).toEqual([...fields].sort());
		expect(fields).not.toContain('id');
		for (const key of ['summary', 'summary_failed', 'items', 'job_id']) expect(fields).toContain(key);
		expect(selectableFields(BUILD_OUTPUT)).not.toContain('build_id');
		expect(selectableFields(BUILD_OUTPUT)).toContain('next_step_code');
	});

	it("the postReceive reads 'Output' and 'Fields' (default Simplified)", async () => {
		const items = [{ json: plan }];
		expect((await outputRunPlan.call(single({}), items))[0]!.json).toHaveProperty('summary_failed', 2);
		expect((await outputRunPlan.call(single({ output: 'raw' }), items))[0]!.json).toBe(plan);
		expect((await outputRunPlan.call(single({ output: 'selected', fields: ['status'] }), items))[0]!.json).toEqual({
			id: 'p',
			status: 'failed',
		});
		expect((await outputBuild.call(single({ output: 'selected', fields: ['status'] }), [{ json: build }]))[0]!.json).toEqual({
			build_id: 'b',
			status: 'ready',
		});
	});
});

describe('Device list search', () => {
	const devicesBody = {
		devices: [
			{ device_id: 'emu-1', name: 'Pixel 8', model: 'Pixel 8', platform: 'android', online: true, busy: false, pool: 'own' },
			{ device_id: 'ios-2', name: 'Test iPhone', model: 'iPhone15,2', platform: 'ios', online: true, busy: true, pool: 'own' },
			{ device_id: 'pool-3', name: 'Shared device (Android)', platform: 'android', online: false, busy: false, pool: 'project', allows_intent_runs: true },
			{ device_id: 'pool-4', name: 'Shared device (Android)', platform: 'android', online: true, busy: false, pool: 'project', allows_intent_runs: false },
		],
		online_count: 3,
	};

	function ctx(project: unknown, body: unknown = devicesBody, statusCode = 200) {
		const seen: IDataObject[] = [];
		const asked: unknown[] = [];
		return {
			seen,
			asked,
			context: {
				getNode: () => NODE,
				getCurrentNodeParameter: (name: string, options?: unknown) => {
					asked.push([name, options]);
					return name === 'project' ? project : undefined;
				},
				getCredentials: async () => ({ apiKey: 'test-key-not-real', baseUrl: 'https://api.coreautomata.com' }),
				helpers: {
					httpRequestWithAuthentication: async (_cred: string, req: IDataObject) => {
						seen.push(req);
						return { statusCode, headers: {}, body };
					},
				},
			} as never,
		};
	}

	it("lists the chosen project's devices from the Device > Get Many endpoint, without pool devices closed to intent runs", async () => {
		const { context, seen, asked } = ctx('proj 1');
		const out = await getDevices.call(context);
		expect(asked).toContainEqual(['project', { extractValue: true }]);
		expect(seen[0]).toMatchObject({ method: 'GET', url: 'https://api.coreautomata.com/api/v1/projects/proj%201/devices' });
		expect(out).toEqual({
			results: [
				{ name: 'Pixel 8 (Android, online)', value: 'emu-1' },
				{ name: 'Test iPhone iPhone15,2 (iOS, busy)', value: 'ios-2' },
				{ name: 'Shared device (Android, offline) - pool-3', value: 'pool-3' },
			],
		});
	});

	it('filters on the label or the device ID, case-insensitively', async () => {
		expect((await getDevices.call(ctx('proj_1').context, 'IPHONE')).results.map((r) => r.value)).toEqual(['ios-2']);
		expect((await getDevices.call(ctx('proj_1').context, 'pool-3')).results.map((r) => r.value)).toEqual(['pool-3']);
		expect((await getDevices.call(ctx('proj_1').context, '  ')).results).toHaveLength(3);
	});

	it('accepts the locator object when the value is not extracted', async () => {
		const { context, seen } = ctx({ __rl: true, mode: 'list', value: 'proj_2' });
		await getDevices.call(context);
		expect(String(seen[0]!.url)).toContain('/api/v1/projects/proj_2/devices');
	});

	it("asks for a 'Project' first, and turns a refused request into the API message", async () => {
		await expect(getDevices.call(ctx('').context)).rejects.toThrow(/No 'Project' is selected.*'Device ID' list/);
		await expect(
			getDevices.call(ctx('proj_1', { detail: { code: 'NOT_VISIBLE', message: 'Project not found.' } }, 404).context),
		).rejects.toThrow('CoreAutomata answered HTTP 404 (NOT_VISIBLE): Project not found.');
	});

	it('labels devices by name, model, platform and state', () => {
		expect(deviceLabel({ device_id: 'd', name: '', platform: 'ios', online: false })).toBe('d (iOS, offline)');
	});

	it('tells shared and unnamed devices apart by their ID', () => {
		const a = deviceLabel({ device_id: 'pool-a', name: 'Shared device (Android)', platform: 'android', online: true, pool: 'project', shared: true });
		const b = deviceLabel({ device_id: 'pool-b', name: 'Shared device (Android)', platform: 'android', online: true, pool: 'project', shared: true });
		expect(a).toBe('Shared device (Android, online) - pool-a');
		expect(b).toBe('Shared device (Android, online) - pool-b');
		expect(a).not.toBe(b);
		expect(deviceLabel({ device_id: 'own-1', name: 'device', model: 'SM-G991B', platform: 'android', online: false })).toBe(
			'device SM-G991B (Android, offline) - own-1',
		);
	});
});

describe('error text', () => {
	const BANNED = /\b(error|problem|failure|mistake)s?\b/i;

	async function thrown(promise: Promise<unknown>): Promise<NodeOperationError | NodeApiError> {
		try {
			await promise;
		} catch (err) {
			return err as NodeOperationError;
		}
		throw new Error('expected a rejection');
	}

	it.each([
		['Tags', () => runPlanBody.call(single({ target: 'tags', tags: '', __itemIndex: 3 }), request())],
		['Case IDs', () => runPlanBody.call(single({ target: 'cases', caseIds: '', __itemIndex: 3 }), request())],
		['Folder', () => runPlanBody.call(single({ target: 'folder', folder: '', __itemIndex: 3 }), request())],
		['Device ID', () => intentRunBody.call(single({ deviceId: '', __itemIndex: 3 }), request())],
		['Intents', () => intentRunBody.call(single({ deviceId: 'dev_1', intents: {}, __itemIndex: 3 }), request())],
		['Base URL', () => checkBaseUrl.call(single({ __baseUrl: 'http://api.coreautomata.com', __itemIndex: 3 }), request())],
	])("names '%s', says how to fix it and ends with the item", async (displayName, run) => {
		const err = await thrown(run());
		expect(err).toBeInstanceOf(NodeOperationError);
		expect(err.message).toContain(`'${displayName}'`);
		expect(err.message.endsWith(' [item 3]')).toBe(true);
		expect(err.context.itemIndex).toBe(3);
		expect(err.message).toMatch(/\b(Enter|Choose|Add|set|must)\b/);
		expect(`${err.message} ${err.description ?? ''}`).not.toMatch(BANNED);
	});

	it('appends the item to API answers inside an execution, not in list searches or the trigger', async () => {
		const err = await thrown(
			throwOnApiError.call(single({ __itemIndex: 2 }), [], {
				statusCode: 409,
				body: { detail: { code: 'IDEMPOTENCY_KEY_REUSED', message: 'Key reused.' } },
				headers: {},
			}),
		);
		expect(err).toBeInstanceOf(NodeApiError);
		expect(err.message).toBe('CoreAutomata answered HTTP 409 (IDEMPOTENCY_KEY_REUSED): Key reused. [item 2]');
		expect(err.context.itemIndex).toBe(2);
		expect(apiError(NODE as never, { statusCode: 500, body: {} }).message).toBe('CoreAutomata answered HTTP 500');
	});

	it('node-authored hints avoid blame words and quote parameter names', () => {
		for (const status of [400, 401, 403, 404, 409, 422, 429, 500]) {
			const err = apiError(NODE as never, { statusCode: status, body: {} });
			expect(`${err.message} ${err.description ?? ''}`).not.toMatch(BANNED);
		}
		for (const code of ['NO_RUNNABLE_ITEMS', 'WEBHOOK_SECRET_MISSING', 'DEVICE_MINUTES_EXCEEDED', 'BUDGET_EXCEEDED']) {
			const err = apiError(NODE as never, { statusCode: 422, body: { detail: { code, message: '' } } });
			expect(String(err.description)).not.toMatch(BANNED);
		}
		expect(String(apiError(NODE as never, { statusCode: 401, body: {} }).description)).toContain("'API Key'");
		expect(String(apiError(NODE as never, { statusCode: 422, body: { detail: { code: 'NO_RUNNABLE_ITEMS' } } }).description)).toContain(
			"'Tags'",
		);
	});
});

describe('Project list search', () => {
	it('names projects by their label and pages on next_cursor', async () => {
		const seen: IDataObject[] = [];
		const ctx = {
			getNode: () => NODE,
			getCredentials: async () => ({ apiKey: 'test-key-not-real', baseUrl: 'https://api.coreautomata.com/' }),
			helpers: {
				httpRequestWithAuthentication: async (_cred: string, req: IDataObject) => {
					seen.push(req);
					return {
						statusCode: 200,
						headers: {},
						body: {
							projects: [
								{ project_id: 'p1', user_content: { name: 'Shop app' }, board_url: 'https://app.coreautomata.com/projects/p1' },
								{ project_id: 'p2', user_content: { name: null } },
							],
							next_cursor: 'c2',
						},
					};
				},
			},
		};
		const out = await getProjects.call(ctx as never, ' shop ', 'c1');
		expect(seen[0]).toMatchObject({
			method: 'GET',
			url: 'https://api.coreautomata.com/api/v1/projects',
			qs: { limit: 50, query: 'shop', cursor: 'c1' },
		});
		expect(out).toEqual({
			results: [
				{ name: 'Shop app', value: 'p1', url: 'https://app.coreautomata.com/projects/p1' },
				{ name: 'p2', value: 'p2', url: undefined },
			],
			paginationToken: 'c2',
		});
	});
});
