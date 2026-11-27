import type { INodePropertyOptions } from 'n8n-workflow';

/**
 * The project events a subscription can carry (the API's PROJECT_SUBSCRIBABLE). A static copy,
 * so the trigger needs no request to draw its form; a test keeps it equal to a recorded
 * GET /api/v1/event-types body. Test deliveries (webhook.test) always arrive, whatever is selected.
 */
export const SUBSCRIBABLE_EVENTS: readonly INodePropertyOptions[] = [
	{
		name: 'Build Analyzed',
		value: 'build.analyzed',
		description: 'A build finished analysis',
	},
	{
		name: 'Case Published',
		value: 'case.published',
		description: "New cases were added to the project's case library",
	},
	{
		name: 'Discovery Completed',
		value: 'discovery.completed',
		description: "A build's discovery finished (coverage review, ready, failed or cancelled)",
	},
	{
		name: 'Intent Run Completed',
		value: 'intent_run.completed',
		description: 'An intent run finished, whatever the result',
	},
	{
		name: 'Intent Run Started',
		value: 'intent_run.started',
		description: 'An intent run started',
	},
	{
		name: 'Run Plan Completed',
		value: 'run_plan.completed',
		description: 'A run plan finished, whatever the result',
	},
	{
		name: 'Run Plan Started',
		value: 'run_plan.started',
		description: 'A run plan started',
	},
	{
		name: 'Schedule Skipped',
		value: 'schedule.skipped',
		description: 'A schedule slot did not start a run',
	},
];

export const DEFAULT_EVENTS = ['run_plan.completed', 'intent_run.completed'];

/** The statuses "Only runs that did not pass" keeps (the legacy "Notify on: failure" set). */
export const NOT_PASSED_STATUSES = ['failed', 'error', 'skipped'];

/**
 * Run sources a subscription hears by default; "Include runs started in the app" adds ui. The API
 * applies the run filter to run plan and intent run events only and ignores it for the others.
 */
export const DEFAULT_RUN_SOURCES = ['api', 'schedule'];
