import { error, fail, redirect, type RequestEvent } from '@sveltejs/kit';
import { apiFetch } from '$lib/server/api';
import { SESSION_COOKIE_NAME } from '$lib/server/cookies';
import type { Actions, PageServerLoad } from './$types';

type Connection = { id: string; client: string; scope: string; expires: string };
type Consent = { id: string; name: string; destination: string; write: boolean };
type Operation = {
	id: string;
	client: string;
	description: string;
	args: Record<string, unknown>;
	summary: Record<string, unknown>;
};

async function account<T>(event: RequestEvent, body: Record<string, unknown>): Promise<T | null> {
	const token = event.cookies.get(SESSION_COOKIE_NAME);
	if (!event.locals.user || !token) return null;
	const response = await apiFetch('/api/mcp/account', {
		method: 'POST',
		redirect: 'error',
		headers: {
			cookie: SESSION_COOKIE_NAME + '=' + encodeURIComponent(token),
			origin: event.url.origin,
			'content-type': 'application/json',
			'x-mcp-account': '1',
			'x-mcp-flow': event.cookies.get('scouts_mcp_flow') ?? ''
		},
		body: JSON.stringify(body)
	});
	if (!response.ok) return null;
	return (await response.json()) as T;
}

export const load: PageServerLoad = async (event) => {
	event.setHeaders({
		'referrer-policy': 'same-origin',
		'x-frame-options': 'DENY',
		'content-security-policy': "frame-ancestors 'none'"
	});
	const query = event.url.searchParams;
	const info = await account<{ url: string; connections: Connection[] }>(event, {
		action: 'connections'
	});
	if (!info) error(404, 'Conectarea asistenților este dezactivată.');
	const operation = query.get('operation');
	const connect = query.has('connect');
	return {
		...info,
		connect,
		operation,
		consent: connect ? await account<Consent>(event, { action: 'authorize' }) : null,
		preview:
			operation && !connect
				? await account<Operation>(event, { action: 'preview', id: operation })
				: null
	};
};

export const actions: Actions = {
	default: async (event) => {
		if (event.request.headers.get('origin') !== event.url.origin)
			return fail(403, { status: 'invalid' });
		const form = await event.request.formData();
		const id = String(form.get('id'));
		const choice = String(form.get('choice'));
		if (['read', 'write', 'deny'].includes(choice)) {
			const result = await account<{ redirect: string }>(event, { action: 'consent', choice, id });
			if (!result) return fail(409, { status: 'invalid' });
			event.cookies.delete('scouts_mcp_flow', { path: '/profile/mcp' });
			redirect(303, result.redirect);
		}
		if (!['approve', 'decline', 'revoke'].includes(choice)) return fail(400, { status: 'invalid' });
		const result = await account<{ status: string }>(
			event,
			choice === 'revoke'
				? { action: 'revoke', id }
				: { action: 'decide', id, approve: choice === 'approve' }
		);
		if (!result) return fail(409, { status: 'invalid' });
		return { status: result.status };
	}
};
