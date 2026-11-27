import type { IExecuteSingleFunctions, INodeExecutionData, INodeProperties } from 'n8n-workflow';

import { cursorPagination, projectLocator } from './descriptions';
import {
	BUILD_OUTPUT,
	RUN_PLAN_OUTPUT,
	buildUploadBody,
	intentRunBody,
	outputBuild,
	outputRunPlan,
	runPlanBody,
	selectableFields,
	type OutputShape,
} from './routing';

const PROJECT_PATH = '{{ encodeURIComponent($parameter.project) }}';
/**
 * One key per execution, node, node run and item. n8n's "Retry On Fail" keeps the run index,
 * so a retry replays the same run instead of starting a second one. The node ID and run index
 * keep two Create nodes, or a node run again in a loop, from replaying each other's run (the
 * API compares only the project on a replay). The project is left out: one node run sends one
 * project per item, and the API answers 409 when a key is reused for another project. About 80
 * characters with n8n's IDs; the API allows 128.
 */
export const IDEMPOTENCY_KEY = '=n8n-{{ $workflow.id }}-{{ $execution.id }}-{{ $nodeId }}-{{ $runIndex }}-{{ $itemIndex }}';

type PostReceiveFn = (this: IExecuteSingleFunctions, items: INodeExecutionData[]) => Promise<INodeExecutionData[]>;

const rootProperty = (property: string) => ({
	postReceive: [{ type: 'rootProperty' as const, properties: { property } }],
});

/**
 * 'Output' (Simplified, Raw, Selected Fields) and its 'Fields' list, for operations whose
 * response has more than 10 fields. The node is usable as an AI agent tool, so it offers a
 * field choice instead of a plain Simplify switch (n8n UX guidelines).
 */
const outputParameters = (
	show: Record<string, string[]>,
	shape: OutputShape,
	postReceive: PostReceiveFn,
): INodeProperties[] => [
	{
		displayName: 'Output',
		name: 'output',
		type: 'options',
		default: 'simplified',
		displayOptions: { show },
		options: [
			{
				name: 'Simplified',
				value: 'simplified',
				description: `Return the 10 most used fields: ${shape.simplified.map(([key]) => key).join(', ')}`,
			},
			{ name: 'Raw', value: 'raw', description: 'Return the full response' },
			{ name: 'Selected Fields', value: 'selected', description: "Return only the fields chosen in 'Fields'" },
		],
		routing: { output: { postReceive: [postReceive] } },
	},
	{
		displayName: 'Fields',
		name: 'fields',
		type: 'multiOptions',
		default: [],
		displayOptions: { show: { ...show, output: ['selected'] } },
		options: selectableFields(shape).map((key) => ({ name: key, value: key })),
		description: `The fields to return. '${shape.idField}' is always included.`,
	},
];

/* ------------------------------------------------------------------------------------- */
/* Project                                                                                */

const project = { resource: ['project'] };

export const projectProperties: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: project },
		options: [
			{
				name: 'Get',
				value: 'get',
				action: 'Get project',
				description: "Get a project's recent builds and runs, pass rate, devices and case counts",
				routing: { request: { method: 'GET', url: `=/api/v1/projects/${PROJECT_PATH}` } },
			},
			{
				name: 'Get Many',
				value: 'getAll',
				action: 'Get many projects',
				description: 'Get the projects this API key can use, newest first',
				routing: { request: { method: 'GET', url: '/api/v1/projects' }, output: rootProperty('projects') },
			},
		],
		default: 'getAll',
	},
	{ ...projectLocator, displayOptions: { show: { ...project, operation: ['get'] } } },
	...cursorPagination({ ...project, operation: ['getAll'] }, 50, ['query']),
	{
		displayName: 'Filters',
		name: 'filters',
		type: 'collection',
		placeholder: 'Add Filter',
		default: {},
		displayOptions: { show: { ...project, operation: ['getAll'] } },
		options: [
			{
				displayName: 'Name Contains',
				name: 'query',
				type: 'string',
				default: '',
				routing: { send: { type: 'query', property: 'query' } },
			},
		],
	},
];

/* ------------------------------------------------------------------------------------- */
/* Build                                                                                  */

const build = { resource: ['build'] };

export const buildProperties: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: build },
		options: [
			{
				name: 'Get',
				value: 'get',
				action: 'Get build',
				description: 'Get the analysis state, app map counts and next step of a build',
				routing: { request: { method: 'GET', url: '=/api/v1/builds/{{ encodeURIComponent($parameter.buildId) }}' } },
			},
			{
				name: 'Upload',
				value: 'upload',
				action: 'Upload build',
				description: 'Upload an APK, AAB or IPA from a binary property and carry cases from an earlier build',
				routing: {
					request: { method: 'POST', url: `=/api/v1/projects/${PROJECT_PATH}/builds` },
					send: { preSend: [buildUploadBody] },
				},
			},
		],
		default: 'upload',
	},
	{ ...projectLocator, displayOptions: { show: { ...build, operation: ['upload'] } } },
	{
		displayName: 'Input Binary Field',
		name: 'binaryPropertyName',
		type: 'string',
		default: 'data',
		required: true,
		displayOptions: { show: { ...build, operation: ['upload'] } },
		hint: 'The name of the input binary field holding the APK, AAB or IPA',
		description: 'Builds are held in memory while they upload; use the CoreAutomata CLI for builds over a few hundred MB',
	},
	{
		displayName: 'Carry From',
		name: 'carryFrom',
		type: 'string',
		default: 'latest',
		displayOptions: { show: { ...build, operation: ['upload'] } },
		description: 'Where cases and the app map come from: "latest", a build ID of this project, or "none"',
	},
	{
		displayName: 'Build ID',
		name: 'buildId',
		type: 'string',
		default: '',
		required: true,
		displayOptions: { show: { ...build, operation: ['get'] } },
	},
	...outputParameters({ ...build, operation: ['get'] }, BUILD_OUTPUT, outputBuild),
];

/* ------------------------------------------------------------------------------------- */
/* Run Plan                                                                               */

const runPlan = { resource: ['runPlan'] };
const planWrite = { ...runPlan, operation: ['create', 'estimate'] };
const planList = { ...runPlan, operation: ['getAll'] };
/** The run plan statuses GET /projects/{id}/run-plans can filter on. */
const RUN_PLAN_STATUSES = ['cancelled', 'cancelling', 'error', 'failed', 'passed', 'queued', 'running', 'skipped'];
const runPlanPages = cursorPagination(planList, 100, ['status']).map((p) =>
	// The API answers the newest 100 run plans at most and has no cursor yet, so Return All
	// is one request with limit=100 (the pagination stops on the missing next_cursor).
	p.name === 'returnAll' ? { ...p, hint: 'CoreAutomata returns the 100 newest run plans at most' } : p,
);

export const runPlanProperties: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: runPlan },
		options: [
			{
				name: 'Create',
				value: 'create',
				action: 'Start run plan',
				description: 'Start a run plan of library cases on devices. Spends agent actions and device minutes.',
				routing: {
					request: {
						method: 'POST',
						url: `=/api/v1/projects/${PROJECT_PATH}/run-plans`,
						headers: { 'Idempotency-Key': IDEMPOTENCY_KEY },
					},
					send: { preSend: [runPlanBody] },
				},
			},
			{
				name: 'Estimate',
				value: 'estimate',
				action: 'Estimate run plan',
				description: 'Estimate what a run plan with these settings would run and cost. Starts nothing and charges nothing.',
				routing: {
					request: { method: 'POST', url: `=/api/v1/projects/${PROJECT_PATH}/run-plans/estimate` },
					send: { preSend: [runPlanBody] },
				},
			},
			{
				name: 'Get',
				value: 'get',
				action: 'Get run plan',
				description: 'Get the status, counts and items of a run plan',
				routing: {
					request: { method: 'GET', url: '=/api/v1/run-plans/{{ encodeURIComponent($parameter.runPlanId) }}' },
				},
			},
			{
				name: 'Get Many',
				value: 'getAll',
				action: 'Get many run plans',
				description: "Get a project's run plans, newest first",
				routing: {
					request: { method: 'GET', url: `=/api/v1/projects/${PROJECT_PATH}/run-plans` },
					output: rootProperty('items'),
				},
			},
			{
				name: 'Get Report',
				value: 'getReport',
				action: 'Get run plan failure report',
				description: 'Get the failure report of a run plan: its first failed item, or one item you name',
				routing: {
					request: {
						method: 'GET',
						url: '=/api/v1/run-plans/{{ encodeURIComponent($parameter.runPlanId) }}/report',
					},
				},
			},
		],
		default: 'create',
	},
	{ ...projectLocator, displayOptions: { show: { ...runPlan, operation: ['create', 'estimate', 'getAll'] } } },
	...runPlanPages,
	{
		displayName: 'Filters',
		name: 'filters',
		type: 'collection',
		placeholder: 'Add Filter',
		default: {},
		displayOptions: { show: planList },
		options: [
			{
				displayName: 'Status',
				name: 'status',
				type: 'options',
				default: 'failed',
				options: RUN_PLAN_STATUSES.map((value) => ({ name: value[0]!.toUpperCase() + value.slice(1), value })),
				description: 'Return only run plans with this status',
				routing: { send: { type: 'query', property: 'status' } },
			},
		],
	},
	{
		displayName: 'Cases to Run',
		name: 'target',
		type: 'options',
		default: 'tags',
		displayOptions: { show: planWrite },
		options: [
			{ name: 'By Tag', value: 'tags', description: 'Library cases with any of these tags' },
			{ name: 'By Case ID', value: 'cases', description: 'These library case IDs' },
			{ name: 'Folder', value: 'folder', description: 'Every case in a folder and its subfolders' },
			{ name: 'Smoke Cases', value: 'smoke', description: 'Cases tagged smoke' },
		],
	},
	{
		displayName: 'Tags',
		name: 'tags',
		type: 'string',
		default: 'smoke',
		displayOptions: { show: { ...planWrite, target: ['tags'] } },
		description: 'Comma-separated library tags, matched case-insensitively',
	},
	{
		displayName: 'Case IDs',
		name: 'caseIds',
		type: 'string',
		default: '',
		displayOptions: { show: { ...planWrite, target: ['cases'] } },
		description: 'Comma-separated library case IDs',
	},
	{
		displayName: 'Folder',
		name: 'folder',
		type: 'string',
		default: '',
		displayOptions: { show: { ...planWrite, target: ['folder'] } },
		description: 'A folder ID or a path such as /Checkout',
	},
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		displayOptions: { show: planWrite },
		options: [
			{
				displayName: 'Build ID',
				name: 'buildId',
				type: 'string',
				default: '',
				description: "Run on this build instead of the project's latest",
			},
			{
				displayName: 'Callback URL',
				name: 'callbackUrl',
				type: 'string',
				default: '',
				description:
					'HTTPS URL that receives a signed POST when the plan finishes, for example a Wait node resume URL. Needs the project signing secret.',
			},
			{
				displayName: 'Device IDs',
				name: 'deviceIds',
				type: 'string',
				default: '',
				description: 'Comma-separated device IDs. Leave empty to let CoreAutomata pick online devices.',
			},
			{
				displayName: 'Install Build',
				name: 'installBuild',
				type: 'boolean',
				default: false,
				description: 'Whether to install the build on each device before the run',
			},
			{
				displayName: 'Max Agent Actions',
				name: 'maxAgentActions',
				type: 'number',
				typeOptions: { minValue: 1 },
				default: 100,
				description: 'Stop the plan once it has used this many agent actions',
			},
			{
				displayName: 'Name',
				name: 'name',
				type: 'string',
				default: '',
			},
			{
				displayName: 'Record Video',
				name: 'recordVideo',
				type: 'boolean',
				default: false,
				description: 'Whether to record a video of each run',
			},
			{
				displayName: 'Stop on First Fail',
				name: 'stopOnFailure',
				type: 'boolean',
				default: false,
				description: "Whether to skip a device's remaining cases after the first one that does not pass (refunded)",
			},
		],
	},
	{
		displayName: 'Run Plan ID',
		name: 'runPlanId',
		type: 'string',
		default: '',
		required: true,
		displayOptions: { show: { ...runPlan, operation: ['get', 'getReport'] } },
	},
	{
		displayName: 'Detail',
		name: 'detail',
		type: 'options',
		default: 'summary',
		displayOptions: { show: { ...runPlan, operation: ['get'] } },
		options: [
			{ name: 'Summary', value: 'summary', description: 'Status and counts' },
			{ name: 'Full', value: 'full', description: 'Status, counts and every item' },
		],
		routing: { send: { type: 'query', property: 'detail' } },
	},
	...outputParameters({ ...runPlan, operation: ['get', 'getAll'] }, RUN_PLAN_OUTPUT, outputRunPlan),
	{
		displayName: 'Item ID',
		name: 'itemId',
		type: 'string',
		default: '',
		displayOptions: { show: { ...runPlan, operation: ['getReport'] } },
		description: 'Report on this item instead of the first failed one',
		routing: { send: { type: 'query', property: 'item_id' } },
	},
];

/* ------------------------------------------------------------------------------------- */
/* Intent Run                                                                             */

const intentRun = { resource: ['intentRun'] };

export const intentRunProperties: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: intentRun },
		options: [
			{
				name: 'Create',
				value: 'create',
				action: 'Start intent run',
				description: 'Start an intent run of plain-language intents on one device. Spends agent actions and device minutes.',
				routing: {
					request: {
						method: 'POST',
						url: '/api/v1/intent-runs',
						headers: { 'Idempotency-Key': IDEMPOTENCY_KEY },
					},
					send: { preSend: [intentRunBody] },
				},
			},
			{
				name: 'Get',
				value: 'get',
				action: 'Get intent run',
				description: 'Get the status and results of an intent run',
				routing: {
					request: { method: 'GET', url: '=/api/v1/intent-runs/{{ encodeURIComponent($parameter.intentRunId) }}' },
				},
			},
		],
		default: 'create',
	},
	{ ...projectLocator, displayOptions: { show: { ...intentRun, operation: ['create'] } } },
	{
		displayName: 'Device ID',
		// Was a string until 0.1.2; the name stays so saved workflows keep their value.
		name: 'deviceId',
		type: 'resourceLocator',
		default: { mode: 'list', value: '' },
		required: true,
		displayOptions: { show: { ...intentRun, operation: ['create'] } },
		description: "The device to run on. The list shows the devices of the chosen 'Project' that accept intent runs.",
		modes: [
			{
				displayName: 'From List',
				name: 'list',
				type: 'list',
				typeOptions: {
					searchListMethod: 'getDevices',
					searchable: true,
				},
			},
			{
				displayName: 'By ID',
				name: 'id',
				type: 'string',
				placeholder: 'e.g. R58M123ABCD',
			},
		],
	},
	{
		displayName: 'Intents',
		name: 'intents',
		type: 'fixedCollection',
		typeOptions: { multipleValues: true },
		default: {},
		placeholder: 'Add Intent',
		displayOptions: { show: { ...intentRun, operation: ['create'] } },
		options: [
			{
				displayName: 'Intent',
				name: 'intent',
				values: [
					{
						displayName: 'Intent',
						name: 'intent',
						type: 'string',
						default: '',
						description: 'A plain-language goal, for example "Log in and open the cart"',
					},
					{
						displayName: 'Title',
						name: 'title',
						type: 'string',
						default: '',
					},
					{
						displayName: 'Expected Result',
						name: 'assert',
						type: 'string',
						default: '',
						description: 'Optional check on the final screen, for example "The cart shows one item"',
					},
				],
			},
		],
	},
	{
		displayName: 'Stop on First Fail',
		name: 'stopOnFailure',
		type: 'boolean',
		default: false,
		displayOptions: { show: { ...intentRun, operation: ['create'] } },
		description: 'Whether to skip the remaining intents after the first one that does not pass',
	},
	{
		displayName: 'Intent Run ID',
		name: 'intentRunId',
		type: 'string',
		default: '',
		required: true,
		displayOptions: { show: { ...intentRun, operation: ['get'] } },
	},
];

/* ------------------------------------------------------------------------------------- */
/* Test Case                                                                              */

const testCase = { resource: ['testCase'] };

export const testCaseProperties: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: testCase },
		options: [
			{
				name: 'Get Many',
				value: 'getAll',
				action: 'Get many test cases',
				description: "Search a project's library test cases and see whether each can run on a build",
				routing: {
					request: { method: 'GET', url: `=/api/v1/projects/${PROJECT_PATH}/cases` },
					output: rootProperty('items'),
				},
			},
		],
		default: 'getAll',
	},
	{ ...projectLocator, displayOptions: { show: testCase } },
	...cursorPagination({ ...testCase, operation: ['getAll'] }, 50, ['build_id', 'folder', 'runnable_only', 'query', 'tag']),
	{
		displayName: 'Filters',
		name: 'filters',
		type: 'collection',
		placeholder: 'Add Filter',
		default: {},
		displayOptions: { show: { ...testCase, operation: ['getAll'] } },
		options: [
			{
				displayName: 'Build ID',
				name: 'build_id',
				type: 'string',
				default: 'latest',
				routing: { send: { type: 'query', property: 'build_id' } },
			},
			{
				displayName: 'Folder',
				name: 'folder',
				type: 'string',
				default: '',
				routing: { send: { type: 'query', property: 'folder' } },
			},
			{
				displayName: 'Runnable Only',
				name: 'runnable_only',
				type: 'boolean',
				default: false,
				description: 'Whether to return only cases that can run on the build',
				routing: { send: { type: 'query', property: 'runnable_only' } },
			},
			{
				displayName: 'Search',
				name: 'query',
				type: 'string',
				default: '',
				description: 'Text to look for in case titles',
				routing: { send: { type: 'query', property: 'query' } },
			},
			{
				displayName: 'Tag',
				name: 'tag',
				type: 'string',
				default: '',
				routing: { send: { type: 'query', property: 'tag' } },
			},
		],
	},
];

/* ------------------------------------------------------------------------------------- */
/* Device                                                                                 */

const device = { resource: ['device'] };

export const deviceProperties: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: device },
		options: [
			{
				name: 'Get Many',
				value: 'getAll',
				action: 'Get many devices',
				description: "Get your devices and the project's pool devices",
				routing: {
					request: { method: 'GET', url: `=/api/v1/projects/${PROJECT_PATH}/devices` },
					output: rootProperty('devices'),
				},
			},
		],
		default: 'getAll',
	},
	{ ...projectLocator, displayOptions: { show: device } },
	{
		displayName: 'Filters',
		name: 'filters',
		type: 'collection',
		placeholder: 'Add Filter',
		default: {},
		displayOptions: { show: { ...device, operation: ['getAll'] } },
		options: [
			{
				displayName: 'Platform',
				name: 'platform',
				type: 'options',
				default: 'android',
				options: [
					{ name: 'Android', value: 'android' },
					{ name: 'iOS', value: 'ios' },
				],
				routing: { send: { type: 'query', property: 'platform' } },
			},
		],
	},
];
