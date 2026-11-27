import { createHash } from 'node:crypto';

import type {
	IDataObject,
	IExecuteSingleFunctions,
	IHookFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
	IN8nHttpFullResponse,
	INode,
	INodeExecutionData,
	IWebhookFunctions,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeOperationError } from 'n8n-workflow';

export const CREDENTIAL_NAME = 'coreAutomataApi';
export const DEFAULT_BASE_URL = 'https://api.coreautomata.com';

/** https:// with a host, or plain http:// to localhost only (local tests). */
const ALLOWED_BASE_URL = /^https:\/\/[^/?#]+|^http:\/\/(localhost|127\.0\.0\.1)(:[0-9]+)?(\/|$)/;

export function isAllowedBaseUrl(url: string): boolean {
	return ALLOWED_BASE_URL.test(url.trim());
}

export function normalizeBaseUrl(url: string | undefined): string {
	return (url || DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
}

export function sha256Hex(text: string): string {
	return createHash('sha256').update(text, 'utf8').digest('hex');
}

type RequestContext = IHookFunctions | ILoadOptionsFunctions | IExecuteSingleFunctions | IWebhookFunctions;

export interface ApiResponse {
	statusCode: number;
	body: IDataObject;
	headers: IDataObject;
}

/** `` [item N]`` for a message about one input item, or nothing when no item is known. */
export function itemSuffix(itemIndex?: number): string {
	return typeof itemIndex === 'number' ? ` [item ${itemIndex}]` : '';
}

/**
 * A NodeOperationError about one input item: the message says what happened and how to fix
 * it (naming the parameter in single quotes) and ends with `` [item N]``.
 */
export function itemError(node: INode, itemIndex: number, message: string, description?: string): NodeOperationError {
	return new NodeOperationError(node, `${message}${itemSuffix(itemIndex)}`, { itemIndex, description });
}

/** The base URL from the credential, refused unless it is https:// (or http://localhost). */
export async function credentialBaseUrl(this: RequestContext, itemIndex?: number): Promise<string> {
	const credentials = await this.getCredentials(CREDENTIAL_NAME);
	const baseUrl = normalizeBaseUrl(credentials.baseUrl as string | undefined);
	if (!isAllowedBaseUrl(baseUrl)) {
		throw new NodeOperationError(
			this.getNode(),
			`The 'Base URL' in the CoreAutomata API credential must start with https://${itemSuffix(itemIndex)}`,
			{
				itemIndex,
				description: "Open the CoreAutomata API credential and set 'Base URL' to https://api.coreautomata.com.",
			},
		);
	}
	return baseUrl;
}

/**
 * One authenticated call to the CoreAutomata API. Never throws on an HTTP status: callers
 * decide what a 404 means and turn the rest into NodeApiError with ``apiError``.
 */
export async function apiRequest(
	this: RequestContext,
	method: IHttpRequestMethods,
	path: string,
	options: { body?: IDataObject; qs?: IDataObject; headers?: IDataObject } = {},
): Promise<ApiResponse> {
	const baseUrl = await credentialBaseUrl.call(this);
	const request: IHttpRequestOptions = {
		method,
		url: `${baseUrl}${path}`,
		qs: options.qs,
		headers: { Accept: 'application/json', ...(options.headers ?? {}) },
		json: true,
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
	};
	if (options.body !== undefined) request.body = options.body;
	const response = (await this.helpers.httpRequestWithAuthentication.call(
		this,
		CREDENTIAL_NAME,
		request,
	)) as IN8nHttpFullResponse;
	const body = response.body;
	return {
		statusCode: response.statusCode,
		body: body && typeof body === 'object' && !Buffer.isBuffer(body) ? (body as IDataObject) : {},
		headers: (response.headers ?? {}) as IDataObject,
	};
}

/** ``detail.code`` and ``detail.message`` of a CoreAutomata error body (either shape). */
export function errorDetail(body: unknown): { code: string; message: string } {
	const detail = body && typeof body === 'object' ? (body as IDataObject).detail : undefined;
	if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
		const d = detail as IDataObject;
		return {
			code: typeof d.code === 'string' ? d.code : '',
			message: typeof d.message === 'string' ? d.message : '',
		};
	}
	if (typeof detail === 'string') return { code: '', message: detail };
	if (Array.isArray(detail)) return { code: 'VALIDATION', message: 'CoreAutomata did not accept the request body.' };
	return { code: '', message: '' };
}

const HINTS: Record<number, string> = {
	401: "Check 'API Key' in the CoreAutomata API credential: the key may be revoked or expired.",
	403: "The key lacks a scope or the project is not on its allow-list. Use a key with the scopes this operation needs (read, run, webhooks) and the project's manager role for the trigger.",
	404: 'CoreAutomata could not find that item, or this key cannot see it.',
	409: 'The request conflicts with the current state of the item.',
	422: 'CoreAutomata did not accept a parameter. The message names it.',
	429: 'CoreAutomata asked to slow down. Retry later.',
};

/** Hints for codes whose fix differs from the status's general hint. */
const CODE_HINTS: Record<string, string> = {
	DEVICE_MINUTES_EXCEEDED:
		"The key's daily device-minute cap or the account's monthly device minutes are used up. Raise the cap on the key, or wait for the next period.",
	BUDGET_EXCEEDED: "The key's monthly action budget is used up. Raise it in CoreAutomata (Integrations > API keys).",
	NO_RUNNABLE_ITEMS:
		"No case matched these settings on this build. Check 'Tags', 'Case IDs' or 'Folder', or use Run Plan > Estimate first.",
	WEBHOOK_SECRET_MISSING:
		"A 'Callback URL' needs the project signing secret. Create one in CoreAutomata (Project settings > Notifications), then try again.",
	API_KEY_SCOPE: 'The key lacks the scope this operation needs: read, run, or webhooks for the trigger.',
	API_KEY_PROJECT_FORBIDDEN: "This project is not on the key's project list. Add it to the key or use another key.",
	MCP_TOKEN_NOT_ALLOWED: 'This is an MCP sign-in token. The REST API needs an API key from Integrations > API keys.',
};

/** A NodeApiError carrying CoreAutomata's ``detail.code`` (and `` [item N]`` when the item is known). */
export function apiError(node: INode, response: { statusCode: number; body: unknown }, itemIndex?: number): NodeApiError {
	const { code, message } = errorDetail(response.body);
	const summary = `CoreAutomata answered HTTP ${response.statusCode}${code ? ` (${code})` : ''}`;
	return new NodeApiError(node, { detail: { code, message }, httpCode: String(response.statusCode) } as JsonObject, {
		message: `${message ? `${summary}: ${message}` : summary}${itemSuffix(itemIndex)}`,
		itemIndex,
		description:
			CODE_HINTS[code] ??
			HINTS[response.statusCode] ??
			'Try again in a few minutes. If it keeps happening, contact CoreAutomata support.',
		httpCode: String(response.statusCode),
	});
}

/* ------------------------------------------------------------------------------------- */
/* Declarative routing helpers (run inside the CoreAutomata action node).                 */

/** preSend for every operation: refuse a non-https Base URL before anything is sent. */
export async function checkBaseUrl(
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	await credentialBaseUrl.call(this, this.getItemIndex());
	return requestOptions;
}

/** postReceive for every operation: a non-2xx answer becomes a NodeApiError with detail.code. */
export async function throwOnApiError(
	this: IExecuteSingleFunctions,
	items: INodeExecutionData[],
	response: IN8nHttpFullResponse,
): Promise<INodeExecutionData[]> {
	if (response.statusCode >= 400) throw apiError(this.getNode(), response, this.getItemIndex());
	return items;
}

/** Splits a comma or newline separated text field into trimmed, non-empty values. */
export function splitList(value: unknown): string[] {
	if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
	if (typeof value !== 'string') return [];
	return value
		.split(/[\n,]/)
		.map((v) => v.trim())
		.filter(Boolean);
}
