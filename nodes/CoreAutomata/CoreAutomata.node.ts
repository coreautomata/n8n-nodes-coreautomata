import { NodeConnectionTypes, type INodeType, type INodeTypeDescription } from 'n8n-workflow';

import { checkBaseUrl, throwOnApiError } from './GenericFunctions';
import { getDevices, getProjects } from './listSearch';
import {
	buildProperties,
	deviceProperties,
	intentRunProperties,
	projectProperties,
	runPlanProperties,
	testCaseProperties,
} from './resources';

export class CoreAutomata implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'CoreAutomata',
		name: 'coreAutomata',
		icon: { light: 'file:../../icons/coreautomata.svg', dark: 'file:../../icons/coreautomata.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Run mobile app test cases and intents on real devices with CoreAutomata',
		defaults: {
			name: 'CoreAutomata',
		},
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'coreAutomataApi',
				required: true,
			},
		],
		requestDefaults: {
			baseURL: '={{ String($credentials.baseUrl || "https://api.coreautomata.com").trim().replace(/\\/+$/, "") }}',
			headers: {
				Accept: 'application/json',
			},
			ignoreHttpStatusErrors: true,
		},
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Build', value: 'build' },
					{ name: 'Device', value: 'device' },
					{ name: 'Intent Run', value: 'intentRun' },
					{ name: 'Project', value: 'project' },
					{ name: 'Run Plan', value: 'runPlan' },
					{ name: 'Test Case', value: 'testCase' },
				],
				default: 'runPlan',
				// Applies to every operation: refuse a non-https Base URL, and turn any non-2xx
				// answer into a NodeApiError carrying CoreAutomata's detail.code.
				routing: {
					send: { preSend: [checkBaseUrl] },
					output: { postReceive: [throwOnApiError] },
				},
			},
			...projectProperties,
			...buildProperties,
			...runPlanProperties,
			...intentRunProperties,
			...testCaseProperties,
			...deviceProperties,
		],
	};

	methods = {
		listSearch: {
			getDevices,
			getProjects,
		},
	};
}
