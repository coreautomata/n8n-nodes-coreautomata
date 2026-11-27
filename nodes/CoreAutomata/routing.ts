import type {
	IDataObject,
	IExecuteSingleFunctions,
	IHttpRequestOptions,
	INodeExecutionData,
} from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { pick, splitList } from './GenericFunctions';

/** The fields "Simplify" keeps on Run Plan > Get (the summary a workflow branches on). */
export const RUN_PLAN_SIMPLE_FIELDS = [
	'id',
	'project_id',
	'job_id',
	'name',
	'status',
	'reason',
	'target_kind',
	'source',
	'created_at',
	'started_at',
	'finished_at',
	'summary',
	'board_url',
] as const;

/** The fields "Simplify" keeps on Build > Get. */
export const BUILD_SIMPLE_FIELDS = [
	'build_id',
	'project_id',
	'platform',
	'status',
	'analysis_state',
	'screen_count',
	'case_count',
	'coverage_percent',
	'next_step',
	'board_url',
] as const;

function simplifier(fields: readonly string[]) {
	return async function (this: IExecuteSingleFunctions, items: INodeExecutionData[]): Promise<INodeExecutionData[]> {
		if (!this.getNodeParameter('simplify', true)) return items;
		return items.map((item) => ({ ...item, json: pick(item.json, fields) }));
	};
}

export const simplifyRunPlan = simplifier(RUN_PLAN_SIMPLE_FIELDS);
export const simplifyBuild = simplifier(BUILD_SIMPLE_FIELDS);

/** The JSON body of Run Plan > Create and Run Plan > Estimate (same shape as the REST API). */
export function runPlanBodyFrom(target: string, values: IDataObject, extra: IDataObject): IDataObject {
	const body: IDataObject = { target_kind: 'cases' };
	if (target === 'tags') body.tags = splitList(values.tags);
	else if (target === 'cases') body.tcms_case_ids = splitList(values.caseIds);
	else if (target === 'folder') body.folder = String(values.folder ?? '').trim();
	else if (target === 'smoke') body.smoke = true;
	const devices = splitList(extra.deviceIds);
	body.device_ids = devices.length ? devices : 'auto';
	if (typeof extra.buildId === 'string' && extra.buildId.trim()) body.build_id = extra.buildId.trim();
	if (typeof extra.name === 'string' && extra.name.trim()) body.name = extra.name.trim();
	if (typeof extra.callbackUrl === 'string' && extra.callbackUrl.trim()) body.callback_url = extra.callbackUrl.trim();
	if (typeof extra.maxAgentActions === 'number' && extra.maxAgentActions > 0) body.max_agent_actions = extra.maxAgentActions;
	for (const [param, field] of [
		['recordVideo', 'record_video'],
		['stopOnFailure', 'stop_on_failure'],
		['installBuild', 'install_build'],
	] as const) {
		if (typeof extra[param] === 'boolean') body[field] = extra[param];
	}
	return body;
}

/** preSend for Run Plan > Create and Estimate. */
export async function runPlanBody(
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const target = this.getNodeParameter('target', 'tags') as string;
	const values: IDataObject = {
		tags: target === 'tags' ? this.getNodeParameter('tags', '') : undefined,
		caseIds: target === 'cases' ? this.getNodeParameter('caseIds', '') : undefined,
		folder: target === 'folder' ? this.getNodeParameter('folder', '') : undefined,
	};
	const body = runPlanBodyFrom(target, values, this.getNodeParameter('additionalFields', {}) as IDataObject);
	if (target === 'tags' && !(body.tags as string[]).length) {
		throw new NodeOperationError(this.getNode(), 'Enter at least one tag', {
			description: 'Tags are matched case-insensitively against library case tags, for example smoke.',
		});
	}
	if (target === 'cases' && !(body.tcms_case_ids as string[]).length) {
		throw new NodeOperationError(this.getNode(), 'Enter at least one case ID');
	}
	requestOptions.body = body;
	return requestOptions;
}

/** preSend for Intent Run > Create. */
export async function intentRunBody(
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const project = this.getNodeParameter('project', '', { extractValue: true }) as string;
	const deviceId = String(this.getNodeParameter('deviceId', '')).trim();
	const rows = ((this.getNodeParameter('intents', {}) as IDataObject).intent ?? []) as IDataObject[];
	const intents = rows
		.map((row) => {
			const item: IDataObject = { intent: String(row.intent ?? '').trim() };
			if (typeof row.title === 'string' && row.title.trim()) item.title = row.title.trim();
			if (typeof row.assert === 'string' && row.assert.trim()) item.assert = row.assert.trim();
			return item;
		})
		.filter((item) => item.intent);
	if (!intents.length) {
		throw new NodeOperationError(this.getNode(), 'Add at least one intent', {
			description: 'An intent is a plain-language goal such as "Log in and open the cart".',
		});
	}
	requestOptions.body = {
		project_id: project,
		device_id: deviceId,
		intents,
		stop_on_failure: this.getNodeParameter('stopOnFailure', false) as boolean,
	};
	return requestOptions;
}

/**
 * preSend for Build > Upload: a multipart body (``file`` + ``carry_from``) built from the
 * item's binary property. The whole file is held in memory; large builds belong in the
 * CoreAutomata CLI or GitHub Action.
 */
export async function buildUploadBody(
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const property = this.getNodeParameter('binaryPropertyName', 'data') as string;
	const binary = this.helpers.assertBinaryData(property);
	const buffer = await this.helpers.getBinaryDataBuffer(property);
	const carryFrom = String(this.getNodeParameter('carryFrom', 'latest') || 'latest').trim();
	const form = new FormData();
	form.append(
		'file',
		new Blob([buffer], { type: binary.mimeType || 'application/octet-stream' }),
		binary.fileName || 'build.apk',
	);
	form.append('carry_from', carryFrom);
	requestOptions.body = form;
	return requestOptions;
}
