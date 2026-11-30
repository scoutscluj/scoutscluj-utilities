import { hasOperationalAccess } from '$lib/auth/roles';
import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ locals }) => {
	if (!hasOperationalAccess(locals.user)) {
		error(403, 'Nu ai acces la administrarea notificărilor.');
	}
};
