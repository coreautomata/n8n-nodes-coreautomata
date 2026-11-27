import { NodeApiError, NodeOperationError, type IDataObject, type IExecuteSingleFunctions } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import {
	apiError,
	checkBaseUrl,
	errorDetail,
	isAllowedBaseUrl,
	throwOnApiError,
} from '../nodes/CoreAutomata/GenericFunctions';
import { getProjects } from '../nodes/CoreAutomata/listSearch';
import {
	buildUploadBody,
	intentRunBody,
	runPlanBody,
	runPlanBodyFrom,
	simplifyBuild,
	simplifyRunPlan,
} from '../nodes/CoreAutomata/routing';
import { NODE } from './context';

/** A fake IExecuteSingleFunctions for the declarative preSend / postReceive functions. */
function single(params: IDataObject, extra: Partial<Record<string, unknown>> = {}): IExecuteSingleFunctions {
	return {
		getNode: () => NODE,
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
		await expect(runPlanBody.call(single({ target: 'cases', caseIds: '' }), request())).rejects.toThrow(/at least one case ID/);
	});
});

describe('Intent Run body', () => {
	it('builds project, device, intents (with title and assert) and stop_on_failure', async () => {
		const out = await intentRunBody.call(
			single({
				project: 'proj_1',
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
		await expect(intentRunBody.call(single({ intents: {} }), request())).rejects.toThrow(/at least one intent/);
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

describe('Simplify', () => {
	const plan = { id: 'p', status: 'passed', summary: { total: 1 }, items: [{}], callback_url: null, record_video: false };
	it('keeps the summary fields when on and everything when off', async () => {
		expect((await simplifyRunPlan.call(single({ simplify: true }), [{ json: plan }]))[0]!.json).toEqual({
			id: 'p',
			status: 'passed',
			summary: { total: 1 },
		});
		expect((await simplifyRunPlan.call(single({ simplify: false }), [{ json: plan }]))[0]!.json).toEqual(plan);
		const build = { build_id: 'b', status: 'ready', user_content: {}, app_content: {} };
		expect((await simplifyBuild.call(single({}), [{ json: build }]))[0]!.json).toEqual({ build_id: 'b', status: 'ready' });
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
