import type { INodeProperties } from 'n8n-workflow';

/** The Project resource locator shared by the action node and the trigger. */
export const projectLocator: INodeProperties = {
	displayName: 'Project',
	name: 'project',
	type: 'resourceLocator',
	default: { mode: 'list', value: '' },
	required: true,
	description: 'The CoreAutomata project',
	modes: [
		{
			displayName: 'From List',
			name: 'list',
			type: 'list',
			typeOptions: {
				searchListMethod: 'getProjects',
				searchable: true,
			},
		},
		{
			displayName: 'By ID',
			name: 'id',
			type: 'string',
			placeholder: 'e.g. 6f1c0d1e-9a8b-4c3d-2e1f-0a9b8c7d6e5f',
		},
	],
};

/** A "Get many" pair: Return All plus Limit, paging on ``next_cursor``. */
export function cursorPagination(
	show: Record<string, string[]>,
	maxLimit: number,
	filterKeys: readonly string[],
): INodeProperties[] {
	// n8n merges this request into the first one shallowly (qs replaces qs), so every query
	// key the first request sent (limit and the filters) is carried over, plus the cursor.
	const qs: Record<string, string> = { limit: '={{ $request.qs?.limit }}' };
	for (const key of filterKeys) qs[key] = `={{ $request.qs?.${key} }}`;
	qs.cursor = '={{ $response.body?.next_cursor }}';
	return [
		{
			displayName: 'Return All',
			name: 'returnAll',
			type: 'boolean',
			displayOptions: { show },
			default: false,
			description: 'Whether to return all results or only up to a given limit',
			routing: {
				send: {
					paginate: '={{ $value }}',
					type: 'query',
					property: 'limit',
					value: String(maxLimit),
				},
				operations: {
					pagination: {
						type: 'generic',
						properties: {
							continue: '={{ !!$response.body?.next_cursor }}',
							request: { qs },
						},
					},
				},
			},
		},
		{
			displayName: 'Limit',
			name: 'limit',
			type: 'number',
			displayOptions: { show: { ...show, returnAll: [false] } },
			typeOptions: { minValue: 1, maxValue: maxLimit },
			default: 50,
			description: 'Max number of results to return',
			routing: {
				send: { type: 'query', property: 'limit' },
				output: { maxResults: '={{ $value }}' },
			},
		},
	];
}
