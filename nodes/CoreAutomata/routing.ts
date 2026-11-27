import type {
	IDataObject,
	IExecuteSingleFunctions,
	IHttpRequestOptions,
	INodeExecutionData,
} from 'n8n-workflow';

import { itemError, splitList } from './GenericFunctions';

/**
 * One field of a simplified output: the output key, then the path to its value in the API
 * response (the key itself when no path is given). Nested values are flattened, for example
 * ``summary.failed`` becomes ``summary_failed``.
 */
export type OutputField = readonly [string, ...string[]];

/** How the 'Output' parameter shapes one operation's response. */
export interface OutputShape {
	/** The response's ID field, always part of the 'Selected Fields' output. */
	idField: string;
	/** The 'Simplified' output: at most 10 fields, most used first. */
	simplified: readonly OutputField[];
	/** Top-level response fields offered in 'Fields' (besides the flattened simplified ones). */
	raw: readonly string[];
}

/** Run Plan > Get and Get Many: the status and counts a workflow branches on. */
export const RUN_PLAN_OUTPUT: OutputShape = {
	idField: 'id',
	simplified: [
		['id'],
		['status'],
		['name'],
		['summary_total', 'summary', 'total'],
		['summary_passed', 'summary', 'passed'],
		['summary_failed', 'summary', 'failed'],
		['reason'],
		['created_at'],
		['finished_at'],
		['board_url'],
	],
	raw: [
		'board_url',
		'callback_url',
		'channel',
		'charged_agent_actions',
		'created_at',
		'device_ids',
		'eta_seconds',
		'finished_at',
		'has_callback',
		'items',
		'job_id',
		'max_agent_actions',
		'name',
		'poll_after_seconds',
		'project_id',
		'reason',
		'record_video',
		'refunded_agent_actions',
		'replayed',
		'retry_failed_strict',
		'run_policy',
		'schedule_id',
		'source',
		'started_at',
		'status',
		'status_url',
		'summary',
		'target_kind',
		'tcms_run_id',
		'tcms_run_path',
		'tcms_run_url',
	],
};

/** Build > Get: the analysis state and app map counts. */
export const BUILD_OUTPUT: OutputShape = {
	idField: 'build_id',
	simplified: [
		['build_id'],
		['status'],
		['analysis_state'],
		['next_step_code', 'next_step', 'code'],
		['platform'],
		['screen_count'],
		['case_count'],
		['coverage_percent'],
		['board_url'],
		['project_id'],
	],
	raw: [
		'analysis_state',
		'app_content',
		'app_map_source',
		'board_url',
		'carried_from_build_id',
		'case_count',
		'coverage_percent',
		'discovery_finished_at',
		'discovery_started_at',
		'edge_count',
		'next_step',
		'package_id',
		'platform',
		'project_id',
		'screen_count',
		'status',
		'user_content',
		'waited_seconds',
	],
};

/** Every field the 'Fields' list offers for a shape, without the ID field, sorted. */
export function selectableFields(shape: OutputShape): string[] {
	const keys = new Set([...shape.raw, ...shape.simplified.map(([key]) => key)]);
	keys.delete(shape.idField);
	return [...keys].sort();
}

function valueAt(json: IDataObject, path: readonly string[]): unknown {
	let value: unknown = json;
	for (const key of path) {
		if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
		value = (value as IDataObject)[key];
	}
	return value === undefined ? null : value;
}

/** The simplified, raw or selected-fields form of one response object. */
export function shapeOutput(json: IDataObject, shape: OutputShape, mode: string, selected: readonly string[] = []): IDataObject {
	if (mode === 'raw') return json;
	const paths = new Map(shape.simplified.map(([key, ...path]) => [key, path.length ? path : [key]]));
	const keys =
		mode === 'selected'
			? [shape.idField, ...selected.filter((key) => key !== shape.idField)]
			: shape.simplified.map(([key]) => key);
	const out: IDataObject = {};
	for (const key of keys) {
		const path = paths.get(key);
		if (path) out[key] = valueAt(json, path) as IDataObject[string];
		else out[key] = key in json && json[key] !== undefined ? json[key] : null;
	}
	return out;
}

function outputMapper(shape: OutputShape) {
	return async function (this: IExecuteSingleFunctions, items: INodeExecutionData[]): Promise<INodeExecutionData[]> {
		const mode = String(this.getNodeParameter('output', 'simplified'));
		if (mode === 'raw') return items;
		const selected = mode === 'selected' ? ((this.getNodeParameter('fields', []) as string[]) ?? []) : [];
		return items.map((item) => ({ ...item, json: shapeOutput(item.json, shape, mode, selected) }));
	};
}

/** postReceive of the 'Output' parameter on Run Plan > Get and Get Many. */
export const outputRunPlan = outputMapper(RUN_PLAN_OUTPUT);
/** postReceive of the 'Output' parameter on Build > Get. */
export const outputBuild = outputMapper(BUILD_OUTPUT);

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
	const itemIndex = this.getItemIndex();
	if (target === 'tags' && !(body.tags as string[]).length) {
		throw itemError(
			this.getNode(),
			itemIndex,
			"'Tags' is empty. Enter at least one library tag, for example smoke",
			"'Tags' are matched case-insensitively against library case tags. Separate several with commas.",
		);
	}
	if (target === 'cases' && !(body.tcms_case_ids as string[]).length) {
		throw itemError(
			this.getNode(),
			itemIndex,
			"'Case IDs' is empty. Enter at least one library case ID",
			'Separate several case IDs with commas. Test Case > Get Many lists them.',
		);
	}
	if (target === 'folder' && !body.folder) {
		throw itemError(this.getNode(), itemIndex, "'Folder' is empty. Enter a folder ID or a path such as /Checkout");
	}
	requestOptions.body = body;
	return requestOptions;
}

/** preSend for Intent Run > Create. */
export async function intentRunBody(
	this: IExecuteSingleFunctions,
	requestOptions: IHttpRequestOptions,
): Promise<IHttpRequestOptions> {
	const itemIndex = this.getItemIndex();
	const project = this.getNodeParameter('project', '', { extractValue: true }) as string;
	// A resource locator since 0.1.2; the API still gets the plain device ID.
	const deviceId = String(this.getNodeParameter('deviceId', '', { extractValue: true }) ?? '').trim();
	if (!deviceId) {
		throw itemError(
			this.getNode(),
			itemIndex,
			"'Device ID' is empty. Choose a device from the list or enter its ID",
			'Device > Get Many lists the devices of a project.',
		);
	}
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
		throw itemError(
			this.getNode(),
			itemIndex,
			"'Intents' has no intent. Add at least one intent with 'Add Intent'",
			'An intent is a plain-language goal such as "Log in and open the cart".',
		);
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
