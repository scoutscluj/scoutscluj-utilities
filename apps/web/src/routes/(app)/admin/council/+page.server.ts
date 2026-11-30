import { error, fail } from '@sveltejs/kit';
import { hasOperationalAccess, hasRole } from '$lib/auth/roles';
import { apiFetch } from '$lib/server/api';
import { SESSION_COOKIE_NAME } from '$lib/server/cookies';
import type { Actions, PageServerLoad } from './$types';

export type CouncilWorkspace = {
	canManage: boolean;
	mandates: {
		id: string;
		memberId: string;
		name: string;
		expiresAt: string | null;
		active: boolean;
	}[];
	candidates: { id: string; name: string }[];
};

const message = async (response: Response) => {
	try {
		const body = await response.json();
		return Array.isArray(body.message)
			? body.message.join(' ')
			: (body.message ?? 'Operațiunea nu a reușit.');
	} catch {
		return 'Serviciul nu este disponibil. Încearcă din nou.';
	}
};

export const load: PageServerLoad = async ({ locals, cookies }) => {
	if (!hasOperationalAccess(locals.user)) error(403, 'Nu ai acces la consiliul centrului local.');
	const response = await apiFetch('/api/members/council', {
		headers: {
			cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(cookies.get(SESSION_COOKIE_NAME) ?? '')}`
		}
	});
	if (!response.ok) error(response.status, await message(response));
	return { council: (await response.json()) as CouncilWorkspace };
};

export const actions: Actions = {
	default: async ({ locals, cookies, request }) => {
		if (!hasRole(locals.user, 'super_admin'))
			return fail(403, {
				success: false,
				message: 'Doar superadministratorii pot modifica componența consiliului.'
			});
		const form = await request.formData();
		const memberId = String(form.get('memberId') ?? '');
		const assignmentId = String(form.get('assignmentId') ?? '');
		const action = String(form.get('action') ?? '');
		const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
		if (
			!uuid.test(memberId) ||
			!['add', 'end'].includes(action) ||
			(action === 'end' && !uuid.test(assignmentId))
		)
			return fail(400, { success: false, message: 'Selectează membrul și mandatul corect.' });
		const expiresAt = String(form.get('expiresAt') ?? '');
		const path = action === 'add' ? 'assignments' : `assignments/${assignmentId}/end`;
		const response = await apiFetch(`/api/members/${memberId}/${path}`, {
			method: 'POST',
			headers: {
				cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(cookies.get(SESSION_COOKIE_NAME) ?? '')}`,
				'content-type': 'application/json'
			},
			body: JSON.stringify(
				action === 'add' ? { role: 'council', expiresAt: expiresAt || undefined } : {}
			)
		});
		if (!response.ok)
			return fail(response.status, { success: false, message: await message(response) });
		return {
			success: true,
			message:
				action === 'add'
					? 'Membrul a fost adăugat în consiliu.'
					: 'Mandatul a fost încheiat. Accesul acordat de acest mandat a fost retras.'
		};
	}
};
