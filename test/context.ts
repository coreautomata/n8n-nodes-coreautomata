import type { IDataObject, IHttpRequestOptions, IHookFunctions, IWebhookFunctions } from 'n8n-workflow';

import type { MockSubscriptionsApi } from './mockApi';

/** Fake n8n contexts: just the members the CoreAutomata nodes call. */

export const NODE = { id: 'node-1', name: 'CoreAutomata Trigger', type: 'coreAutomataTrigger', typeVersion: 1, parameters: {} };

export interface FakeOptions {
	api: MockSubscriptionsApi;
	staticData?: IDataObject;
	webhookUrl?: string;
	params?: IDataObject;
	workflowId?: string;
	baseUrl?: string;
	/** Throw a transport failure for the first N requests (the request never got an answer). */
	dropFirst?: number;
}

function helpers(opts: FakeOptions) {
	let drops = opts.dropFirst ?? 0;
	return {
		async httpRequestWithAuthentication(_credential: string, request: IHttpRequestOptions) {
			if (drops > 0) {
				drops--;
				throw new Error('socket hang up');
			}
			const res = opts.api.handle(
				String(request.method ?? 'GET'),
				request.url,
				(request.headers ?? {}) as Record<string, unknown>,
				request.body,
			);
			if (!request.returnFullResponse || !request.ignoreHttpStatusErrors) {
				throw new Error('the nodes always ask for the full response and handle statuses themselves');
			}
			return res;
		},
		returnJsonArray(data: IDataObject | IDataObject[]) {
			return (Array.isArray(data) ? data : [data]).map((json) => ({ json }));
		},
	};
}

function base(opts: FakeOptions) {
	const staticData = opts.staticData ?? {};
	const params: IDataObject = {
		project: 'proj_1',
		events: ['run_plan.completed', 'intent_run.completed'],
		options: {},
		...(opts.params ?? {}),
	};
	return {
		staticData,
		getNode: () => NODE,
		getWorkflow: () => ({ id: opts.workflowId ?? 'wf_42', active: true }),
		getWorkflowStaticData: () => staticData,
		getCredentials: async () => ({ apiKey: 'test-key-not-real', baseUrl: opts.baseUrl ?? opts.api.baseUrl }),
		getNodeWebhookUrl: () => opts.webhookUrl ?? 'https://n8n.example.com/webhook/abc/webhook',
		getNodeParameter: (name: string, fallback?: unknown) => (name in params ? params[name] : fallback),
		helpers: helpers(opts),
	};
}

export function hookContext(opts: FakeOptions): IHookFunctions & { staticData: IDataObject } {
	return base(opts) as unknown as IHookFunctions & { staticData: IDataObject };
}

export interface WebhookCall {
	status?: number;
	ended: boolean;
}

export function webhookContext(
	opts: FakeOptions & { rawBody?: unknown; headers?: Record<string, string> },
): IWebhookFunctions & { staticData: IDataObject; call: WebhookCall } {
	const call: WebhookCall = { ended: false };
	const ctx = {
		...base(opts),
		call,
		getRequestObject: () => ({ rawBody: opts.rawBody, body: {}, headers: opts.headers ?? {} }),
		getHeaderData: () => opts.headers ?? {},
		getResponseObject: () => ({
			status(code: number) {
				call.status = code;
				return {
					end() {
						call.ended = true;
					},
				};
			},
		}),
	};
	return ctx as unknown as IWebhookFunctions & { staticData: IDataObject; call: WebhookCall };
}
