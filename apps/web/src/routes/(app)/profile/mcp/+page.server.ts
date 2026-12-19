import { error, fail, redirect } from '@sveltejs/kit';
import { account, type Connection } from '$lib/server/mcp';
import type { Actions, PageServerLoad } from './$types';
type Consent = { id: string; name: string; destination: string; write: boolean };
type Operation = {
	id: string;
	client: string;
	description: string;
	args: Record<string, unknown>;
	summary: Record<string, unknown>;
};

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
