import type { IDataObject, ILoadOptionsFunctions, INodeListSearchItems, INodeListSearchResult } from 'n8n-workflow';

import { apiError, apiRequest } from './GenericFunctions';

/** "From list" for the Project resource locator: the projects this key can use, newest first. */
export async function getProjects(
	this: ILoadOptionsFunctions,
	filter?: string,
	paginationToken?: string,
): Promise<INodeListSearchResult> {
	const qs: IDataObject = { limit: 50 };
	if (filter && filter.trim()) qs.query = filter.trim().slice(0, 100);
	if (paginationToken) qs.cursor = paginationToken;
	const response = await apiRequest.call(this, 'GET', '/api/v1/projects', { qs });
	if (response.statusCode >= 400) throw apiError(this.getNode(), response);
	const projects = Array.isArray(response.body.projects) ? (response.body.projects as IDataObject[]) : [];
	const results: INodeListSearchItems[] = projects.map((p) => {
		const id = String(p.project_id ?? '');
		const label = (p.user_content as IDataObject | undefined)?.name;
		return {
			name: typeof label === 'string' && label ? label : id,
			value: id,
			url: typeof p.board_url === 'string' ? p.board_url : undefined,
		};
	});
	const next = response.body.next_cursor;
	return { results, paginationToken: typeof next === 'string' && next ? next : undefined };
}
