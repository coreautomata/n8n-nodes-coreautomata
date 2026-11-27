import type { IDataObject, ILoadOptionsFunctions, INodeListSearchItems, INodeListSearchResult } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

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

/** The project chosen in the node, whether the locator hands back a value or the locator object. */
function currentProject(this: ILoadOptionsFunctions): string {
	const value = this.getCurrentNodeParameter('project', { extractValue: true });
	if (value && typeof value === 'object') return String((value as IDataObject).value ?? '').trim();
	return String(value ?? '').trim();
}

/**
 * "Pixel 8 (Android, online)": the device name, its model when it differs, platform and state.
 * Shared (project pool) devices and unnamed ones all carry the same generic name, so their
 * label adds the device ID to tell them apart: "Shared device (Android, online) - pool-3".
 */
export function deviceLabel(device: IDataObject): string {
	const id = String(device.device_id ?? '');
	const platform = device.platform === 'ios' ? 'iOS' : 'Android';
	const state = device.busy ? 'busy' : device.online ? 'online' : 'offline';
	const rawName = typeof device.name === 'string' ? device.name : '';
	if (device.pool === 'project' || device.shared === true || rawName.startsWith('Shared device')) {
		return `Shared device (${platform}, ${state}) - ${id}`;
	}
	const name = rawName || id;
	const model = typeof device.model === 'string' && device.model && device.model !== name ? ` ${device.model}` : '';
	const suffix = rawName === 'device' ? ` - ${id}` : '';
	return `${name}${model} (${platform}, ${state})${suffix}`;
}

/**
 * "From list" for Intent Run > Create 'Device ID': the selected project's devices (your own,
 * then the project's pool) from the endpoint Device > Get Many calls. Pool devices whose owner
 * turned intent runs off are left out: an intent run on them is always refused.
 */
export async function getDevices(this: ILoadOptionsFunctions, filter?: string): Promise<INodeListSearchResult> {
	const project = currentProject.call(this);
	if (!project) {
		throw new NodeOperationError(
			this.getNode(),
			"No 'Project' is selected. Choose a project in 'Project', then open the 'Device ID' list again",
		);
	}
	const response = await apiRequest.call(this, 'GET', `/api/v1/projects/${encodeURIComponent(project)}/devices`);
	if (response.statusCode >= 400) throw apiError(this.getNode(), response);
	const devices = Array.isArray(response.body.devices) ? (response.body.devices as IDataObject[]) : [];
	const needle = (filter ?? '').trim().toLowerCase();
	const results: INodeListSearchItems[] = devices
		.filter((d) => typeof d.device_id === 'string' && d.device_id && d.allows_intent_runs !== false)
		.map((d) => ({ name: deviceLabel(d), value: String(d.device_id) }))
		.filter((item) => !needle || item.name.toLowerCase().includes(needle) || item.value.toLowerCase().includes(needle));
	return { results };
}
