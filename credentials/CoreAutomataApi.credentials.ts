import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

/**
 * A CoreAutomata API key, sent as a Bearer token.
 *
 * The key is only attached when the base URL is https:// (or http:// on localhost, for local
 * tests), so a mistyped plain-http URL never receives it.
 */
export class CoreAutomataApi implements ICredentialType {
	name = 'coreAutomataApi';

	displayName = 'CoreAutomata API';

	icon: Icon = { light: 'file:../icons/coreautomata.svg', dark: 'file:../icons/coreautomata.dark.svg' };

	documentationUrl = 'https://github.com/coreautomata/n8n-nodes-coreautomata#credentials';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			description:
				'A CoreAutomata API key (Integrations > API keys). Give it only the scopes this workflow needs: read, run, and webhooks for the trigger.',
		},
		{
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'string',
			default: 'https://api.coreautomata.com',
			description:
				'Leave the default unless CoreAutomata support gave you another address. Must start with https://.',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization:
					'={{ /^https:\\/\\/[^/?#]+|^http:\\/\\/(localhost|127\\.0\\.0\\.1)(:[0-9]+)?(\\/|$)/.test(String($credentials.baseUrl).trim()) ? "Bearer " + $credentials.apiKey : "" }}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{ String($credentials.baseUrl).trim().replace(/\\/+$/, "") }}',
			url: '/api/v1/projects',
			method: 'GET',
			qs: { limit: 1 },
		},
	};
}
