import { randomBytes } from 'node:crypto';

import {
	NodeApiError,
	NodeConnectionTypes,
	NodeOperationError,
	sleep,
	type IDataObject,
	type IHookFunctions,
	type INodeType,
	type INodeTypeDescription,
	type IWebhookFunctions,
	type IWebhookResponseData,
	type JsonObject,
} from 'n8n-workflow';

import { projectLocator } from '../CoreAutomata/descriptions';
import { apiError, apiRequest, sha256Hex, type ApiResponse } from '../CoreAutomata/GenericFunctions';
import { getProjects } from '../CoreAutomata/listSearch';
import { DEFAULT_EVENTS, DEFAULT_RUN_SOURCES, NOT_PASSED_STATUSES, SUBSCRIBABLE_EVENTS } from './events';
import { verifyStandardWebhook } from './verify';

const SUBSCRIPTIONS = '/api/v1/webhook-subscriptions';
/** Remember delivered webhook-ids this long (best effort; retries are much closer together). */
export const DEDUPE_SEC = 600;
/** Attempts per create() for 429/5xx answers and network drops; all reuse one Idempotency-Key. */
const CREATE_ATTEMPTS = 3;
const RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);

interface TriggerStaticData extends IDataObject {
	subscriptionId?: string;
	secret?: string;
	seen?: IDataObject;
}

function clearSubscription(data: TriggerStaticData): void {
	delete data.subscriptionId;
	delete data.secret;
	delete data.seen;
}

function subscriptionPath(id: string): string {
	return `${SUBSCRIPTIONS}/${encodeURIComponent(id)}`;
}

/** The unverified body's subscription_id, used only to decide between 401 and 410. */
function claimedSubscriptionId(raw: Buffer): string {
	try {
		const parsed = JSON.parse(raw.toString('utf8')) as IDataObject;
		return typeof parsed?.subscription_id === 'string' ? parsed.subscription_id : '';
	} catch {
		return '';
	}
}

export class CoreAutomataTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'CoreAutomata Trigger',
		name: 'coreAutomataTrigger',
		icon: { light: 'file:../../icons/coreautomata.svg', dark: 'file:../../icons/coreautomata.dark.svg' },
		group: ['trigger'],
		version: 1,
		subtitle: '={{$parameter["events"].join(", ")}}',
		description: 'Starts the workflow on signed CoreAutomata events, such as a finished run plan',
		defaults: {
			name: 'CoreAutomata Trigger',
		},
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'coreAutomataApi',
				required: true,
			},
		],
		webhooks: [
			{
				name: 'default',
				httpMethod: 'POST',
				responseMode: 'onReceived',
				path: 'webhook',
			},
		],
		properties: [
			{
				displayName:
					'CoreAutomata must reach this workflow over public HTTPS on port 443 or 8443. A private n8n can use the polling template instead.',
				name: 'notice',
				type: 'notice',
				default: '',
			},
			projectLocator,
			{
				displayName: 'Events',
				name: 'events',
				type: 'multiOptions',
				required: true,
				// The strict lint wants an array literal here; a test keeps it equal to DEFAULT_EVENTS.
				default: ['run_plan.completed', 'intent_run.completed'],
				options: [...SUBSCRIBABLE_EVENTS],
				description: 'The events that start this workflow. Test events from CoreAutomata always arrive.',
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				options: [
					{
						displayName: 'Include Runs Started in the App',
						name: 'includeAppRuns',
						type: 'boolean',
						default: false,
						description:
							'Whether run plan and intent run events also fire for runs started in the CoreAutomata app (by default only API and scheduled runs). Other events are not affected.',
					},
					{
						displayName: 'Only Runs That Did Not Pass',
						name: 'onlyNotPassed',
						type: 'boolean',
						default: false,
						description:
							'Whether run plan and intent run completion events fire only for failed, errored or skipped runs. Other events are not affected.',
					},
				],
			},
		],
	};

	methods = {
		listSearch: {
			getProjects,
		},
	};

	webhookMethods = {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node') as TriggerStaticData;
				const id = typeof data.subscriptionId === 'string' ? data.subscriptionId : '';
				if (!id) return false;
				const found = await apiRequest.call(this, 'GET', subscriptionPath(id));
				if (found.statusCode === 404) {
					clearSubscription(data);
					return false;
				}
				if (found.statusCode >= 400) throw apiError(this.getNode(), found);
				const webhookUrl = (this.getNodeWebhookUrl('default') ?? '').trim();
				if (found.body.status === 'active' && found.body.url_sha256 === sha256Hex(webhookUrl)) return true;
				// Disabled (410, revoked key, failing) or pointing elsewhere: remove it so create()
				// makes a fresh subscription with a fresh secret.
				const removed = await apiRequest.call(this, 'DELETE', subscriptionPath(id));
				if (removed.statusCode >= 400 && removed.statusCode !== 404) throw apiError(this.getNode(), removed);
				clearSubscription(data);
				return false;
			},

			async create(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node') as TriggerStaticData;
				const webhookUrl = (this.getNodeWebhookUrl('default') ?? '').trim();
				const projectId = String(this.getNodeParameter('project', '', { extractValue: true }) ?? '').trim();
				const events = this.getNodeParameter('events', DEFAULT_EVENTS) as string[];
				const options = this.getNodeParameter('options', {}) as IDataObject;
				if (!projectId) {
					throw new NodeOperationError(
						this.getNode(),
						"No 'Project' is selected. Choose a project in 'Project', then activate the workflow again",
					);
				}
				if (!events.length) {
					throw new NodeOperationError(
						this.getNode(),
						"'Events' is empty. Choose at least one event in 'Events', then activate the workflow again",
					);
				}
				const workflowId = String(this.getWorkflow().id ?? 'unsaved');
				// A fresh nonce for every create(): a re-activation never replays an older
				// subscription or its secret; only this call's own retries share the key.
				const nonce = randomBytes(8).toString('hex');
				const idempotencyKey = `n8n-${workflowId}-${sha256Hex(webhookUrl).slice(0, 12)}-${nonce}`;
				const body: IDataObject = {
					project_id: projectId,
					kind: 'webhook',
					url: webhookUrl,
					events,
					filter: {
						run_sources: options.includeAppRuns ? [...DEFAULT_RUN_SOURCES, 'ui'] : [...DEFAULT_RUN_SOURCES],
						run_status_in: options.onlyNotPassed ? [...NOT_PASSED_STATUSES] : null,
					},
					description: `n8n workflow ${workflowId}`.slice(0, 200),
					source: 'n8n',
				};
				let created: ApiResponse | undefined;
				for (let attempt = 1; attempt <= CREATE_ATTEMPTS; attempt++) {
					try {
						created = await apiRequest.call(this, 'POST', SUBSCRIPTIONS, {
							body,
							headers: { 'Idempotency-Key': idempotencyKey },
						});
					} catch (transportFailure) {
						// Our own refusal (for example a Base URL that is not https://) never left
						// n8n: fail at once. The constructor hands back the same error object.
						if (transportFailure instanceof NodeOperationError) {
							throw new NodeOperationError(this.getNode(), transportFailure);
						}
						// The request may have reached CoreAutomata: retry with the same key.
						if (attempt === CREATE_ATTEMPTS) {
							throw new NodeApiError(this.getNode(), transportFailure as JsonObject);
						}
						await sleep(1000 * attempt);
						continue;
					}
					if (!RETRY_STATUSES.has(created.statusCode) || attempt === CREATE_ATTEMPTS) break;
					await sleep(1000 * attempt);
				}
				if (!created || created.statusCode >= 400) {
					throw apiError(this.getNode(), created ?? { statusCode: 0, body: {} });
				}
				const id = typeof created.body.id === 'string' ? created.body.id : '';
				const secret = typeof created.body.secret === 'string' ? created.body.secret : '';
				if (!id || !secret) {
					throw new NodeOperationError(this.getNode(), 'CoreAutomata did not return a subscription ID and signing secret', {
						description: 'Deactivate and activate the workflow again. If it keeps happening, contact CoreAutomata support.',
					});
				}
				data.subscriptionId = id;
				data.secret = secret;
				data.seen = {};
				return true;
			},

			async delete(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node') as TriggerStaticData;
				const id = typeof data.subscriptionId === 'string' ? data.subscriptionId : '';
				if (id) {
					const removed = await apiRequest.call(this, 'DELETE', subscriptionPath(id));
					if (removed.statusCode >= 400 && removed.statusCode !== 404) throw apiError(this.getNode(), removed);
				}
				clearSubscription(data);
				return true;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const req = this.getRequestObject() as unknown as { rawBody?: unknown };
		const res = this.getResponseObject();
		const answer = (status: number): IWebhookResponseData => {
			res.status(status).end();
			return { noWebhookResponse: true };
		};

		// Only the exact bytes CoreAutomata signed can be verified; never re-serialise JSON.
		const raw = Buffer.isBuffer(req.rawBody) ? req.rawBody : undefined;
		if (!raw || raw.length === 0) return answer(401);

		const data = this.getWorkflowStaticData('node') as TriggerStaticData;
		const storedId = typeof data.subscriptionId === 'string' ? data.subscriptionId : '';
		const verdict = verifyStandardWebhook({
			secret: typeof data.secret === 'string' ? data.secret : '',
			headers: this.getHeaderData() as Record<string, string | string[] | undefined>,
			body: raw,
			nowSec: Math.floor(Date.now() / 1000),
		});
		if (!verdict.ok) {
			// 410 tells CoreAutomata to disable a subscription this workflow no longer owns (an
			// older one still pointing here). Only when this workflow has its own subscription,
			// the body names a different one, and our secret does not verify it.
			const claimed = claimedSubscriptionId(raw);
			return answer(storedId && claimed && claimed !== storedId ? 410 : 401);
		}

		let envelope: IDataObject;
		try {
			envelope = JSON.parse(raw.toString('utf8')) as IDataObject;
		} catch {
			return answer(400);
		}
		// Only subscription deliveries belong here (never a run plan callback envelope).
		if (!envelope || envelope.channel !== 'subscription') return answer(401);

		// Best-effort de-duplication: deliveries are at-least-once, so the same webhook-id can
		// arrive twice. Answer 200 without starting the workflow.
		const now = Math.floor(Date.now() / 1000);
		const seen: IDataObject = data.seen && typeof data.seen === 'object' ? data.seen : {};
		for (const key of Object.keys(seen)) {
			if (now - Number(seen[key]) > DEDUPE_SEC) delete seen[key];
		}
		if (seen[verdict.webhookId]) {
			data.seen = seen;
			return answer(200);
		}
		seen[verdict.webhookId] = now;
		data.seen = seen;

		return {
			workflowData: [
				this.helpers.returnJsonArray([
					{
						event: envelope.type ?? null,
						webhook_id: verdict.webhookId,
						timestamp: envelope.timestamp ?? null,
						project_id: envelope.project_id ?? null,
						subscription_id: envelope.subscription_id ?? null,
						data: (envelope.data as IDataObject | undefined) ?? null,
					},
				]),
			],
		};
	}
}
