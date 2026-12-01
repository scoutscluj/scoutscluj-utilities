import { error, fail } from '@sveltejs/kit';
import { hasRole } from '$lib/auth/roles';
import { apiFetch } from '$lib/server/api';
import { SESSION_COOKIE_NAME } from '$lib/server/cookies';
import type { Actions, PageServerLoad, RequestEvent } from './$types';

export type LocalAccessMember = {
	id: string;
	orgoId: number;
	cardId: string | null;
	name: string;
	localCenterName: string | null;
	category: string | null;
	enabled: boolean;
	status: string;
	reason: string;
	grantedAt: string;
	grantedBy: number;
	hasAccount: boolean;
};
export type LocalAccessPreview = {
	orgoId: number;
	cardId: string | null;
	name: string;
	localCenterName: string;
	category: string;
	version: string;
};

const headers = (event: RequestEvent) => ({
	cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(event.cookies.get(SESSION_COOKIE_NAME) ?? '')}`,
	'content-type': 'application/json'
});
const apiMessage = async (response: Response) => {
	try {
		const body = await response.json();
		return Array.isArray(body.message)
			? body.message.join(' ')
			: (body.message ?? 'Operațiunea nu a reușit.');
	} catch {
		return 'Serviciul nu este disponibil. Încearcă din nou.';
	}
};
const requireAdmin = (event: RequestEvent) => {
	if (!hasRole(event.locals.user, 'super_admin'))
		error(403, 'Nu ai acces la administrarea accesului local.');
};

export const load: PageServerLoad = async (event) => {
	requireAdmin(event);
	const response = await apiFetch('/api/members/local-access', { headers: headers(event) });
	if (!response.ok) error(response.status, await apiMessage(response));
	return { members: (await response.json()) as LocalAccessMember[] };
};

export const actions: Actions = {
	preview: async (event) => {
		requireAdmin(event);
		const body = await event.request.formData();
		const identifier = String(body.get('identifier') ?? '').trim();
		const response = await apiFetch('/api/members/local-access/preview', {
			method: 'POST',
			headers: headers(event),
			body: JSON.stringify({ identifier })
		});
		if (!response.ok)
			return fail(response.status, {
				success: false,
				message: await apiMessage(response),
				identifier
			});
		return { success: true, identifier, preview: (await response.json()) as LocalAccessPreview };
	},
	grant: async (event) => {
		requireAdmin(event);
		const body = await event.request.formData();
		const response = await apiFetch('/api/members/local-access/grant', {
			method: 'POST',
			headers: headers(event),
			body: JSON.stringify({
				identifier: String(body.get('identifier') ?? ''),
				version: String(body.get('version') ?? ''),
				category: String(body.get('category') ?? ''),
				reason: String(body.get('reason') ?? '')
			})
		});
		if (!response.ok)
			return fail(response.status, { success: false, message: await apiMessage(response) });
		return {
			success: true,
			message: 'Accesul local a fost acordat. Atribuie responsabilitățile din fișa membrului.'
		};
	},
	revoke: async (event) => {
		requireAdmin(event);
		const body = await event.request.formData();
		const id = String(body.get('id') ?? '');
		if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))
			return fail(400, { success: false, message: 'Selectează persoana corectă.' });
		const response = await apiFetch(`/api/members/local-access/${id}/revoke`, {
			method: 'POST',
			headers: headers(event),
			body: '{}'
		});
		if (!response.ok)
			return fail(response.status, { success: false, message: await apiMessage(response) });
		return {
			success: true,
			message: 'Accesul local și responsabilitățile locale au fost retrase.'
		};
	}
};
