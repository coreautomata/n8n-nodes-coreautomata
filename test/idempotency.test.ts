import { Workflow, type INode, type INodeExecutionData, type INodeTypes } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { CoreAutomata } from '../nodes/CoreAutomata/CoreAutomata.node';
import { IDEMPOTENCY_KEY } from '../nodes/CoreAutomata/resources';

/**
 * The Idempotency-Key expression evaluated by n8n's own expression engine, the way the
 * declarative routing resolves `routing.request.headers` for each item of each node run.
 */
const nodeType = new CoreAutomata();
const nodeTypes = {
	getByName: () => nodeType,
	getByNameAndVersion: () => nodeType,
	getKnownTypes: () => ({}),
} as unknown as INodeTypes;

const WORKFLOW_ID = 'Xk3pQ9vT2mLw8RbN'; // n8n workflow IDs are 16-character nanoids
const NODE_A = { id: '0f8b2c1e-6a4d-4e2b-9c7f-1d3e5a7b9c11', name: 'Start smoke run' };
const NODE_B = { id: '7c1d9e3f-2b4a-4c6d-8e0f-a1b2c3d4e5f6', name: 'Start checkout run' };

function node(n: { id: string; name: string }): INode {
	return {
		id: n.id,
		name: n.name,
		type: 'coreAutomata',
		typeVersion: 1,
		position: [0, 0],
		parameters: {
			resource: 'runPlan',
			operation: 'create',
			project: { __rl: true, mode: 'id', value: 'proj_1' },
		},
	};
}

const workflow = new Workflow({
	id: WORKFLOW_ID,
	nodes: [node(NODE_A), node(NODE_B)],
	connections: {},
	active: true,
	nodeTypes,
});
const items: INodeExecutionData[] = [{ json: {} }, { json: {} }];

function keyFor(nodeName: string, runIndex: number, itemIndex: number, executionId = '4711'): string {
	return String(
		workflow.expression.getParameterValue(IDEMPOTENCY_KEY, null, runIndex, itemIndex, nodeName, items, 'trigger', {
			$execution: { id: executionId },
		}),
	);
}

describe('Idempotency-Key on Run Plan > Create and Intent Run > Create', () => {
	it('names the workflow, execution, node, node run and item', () => {
		expect(keyFor(NODE_A.name, 2, 1)).toBe(`n8n-${WORKFLOW_ID}-4711-${NODE_A.id}-2-1`);
	});

	it('differs for two Create nodes in one execution (same project, same item)', () => {
		expect(keyFor(NODE_A.name, 0, 0)).not.toBe(keyFor(NODE_B.name, 0, 0));
	});

	it('differs for a second run of one node in one execution (Loop Over Items restarts the item index)', () => {
		expect(keyFor(NODE_A.name, 0, 0)).not.toBe(keyFor(NODE_A.name, 1, 0));
	});

	it('differs per item and per execution, and stays the same for a retry of the same item', () => {
		expect(keyFor(NODE_A.name, 0, 0)).not.toBe(keyFor(NODE_A.name, 0, 1));
		expect(keyFor(NODE_A.name, 0, 0)).not.toBe(keyFor(NODE_A.name, 0, 0, '4712'));
		// Retry On Fail re-runs the item with the same run index: the API replays the first run.
		expect(keyFor(NODE_A.name, 0, 0)).toBe(keyFor(NODE_A.name, 0, 0));
	});

	it('fits the 128 characters the API allows, with room to spare', () => {
		const key = keyFor(NODE_A.name, 9999, 99999, '9'.repeat(20));
		expect(key.length).toBeLessThanOrEqual(128);
	});
});
