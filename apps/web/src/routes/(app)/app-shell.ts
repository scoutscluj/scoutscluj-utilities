import { hasOperationalAccess } from '$lib/auth/roles';
import { managesActivity } from '$lib/auth/activity-access';
import { resolve } from '$app/paths';
import { hasRole } from '$lib/auth/roles';
import type { AppHref, CurrentUser, MenuItem } from '$lib/auth/types';
import type { SidebarActivity, SidebarActivityDepartment } from '$lib/activities/sidebar-activity';

export const activitiesGroupKey = 'activities';

export const departmentLabels: Record<SidebarActivityDepartment, string> = {
	finance: 'Financiar',
	kitchen: 'Bucătărie',
	program: 'Program',
	logistics: 'Logistică',
	administrative: 'Administrativ'
};

const activityStatusLabels: Record<SidebarActivity['status'], string> = {
	planned: 'Planificată',
	active: 'În desfășurare',
	completed: 'Încheiată',
	cancelled: 'Anulată'
};

const activityTypeLabels: Record<SidebarActivity['type'], string> = {
	camp: 'Camp',
	hike: 'Drumeție',
	festival: 'Festival',
	training: 'Formare',
	meeting: 'Întâlnire',
	other: 'Alt tip'
};

export const canSee = (item: MenuItem, user: CurrentUser) =>
	!item.disabled &&
	(!item.requiresOperationalAccess || hasOperationalAccess(user)) &&
	(!item.requiresAdultDocumentsAdmin || user.canManageAdultDocuments === true) &&
	(!item.minRole || hasRole(user, item.minRole)) &&
	(!item.anyRole || item.anyRole.some((role) => hasRole(user, role)));

export const visibleChildren = (item: MenuItem, user: CurrentUser) =>
	item.children?.filter((child) => canSee(child, user)) ?? [];

export const menuHref = (href: AppHref) => {
	switch (href) {
		case '/units':
			return resolve('/units');
		case '/cotizatie':
			return resolve('/cotizatie');
		case '/activitati':
			return resolve('/activitati');
		case '/membership':
			return resolve('/membership');
		case '/':
			return resolve('/');
		case '/profile':
			return resolve('/profile');
		case '/admin/members':
			return resolve('/admin/members');
		case '/admin/adult-documents':
			return resolve('/admin/adult-documents');
		case '/admin':
			return resolve('/admin');
		case '/admin/finance':
			return resolve('/admin/finance');
		case '/admin/finance/membership':
			return resolve('/admin/finance/membership');
		case '/admin/finance/receipts':
			return resolve('/admin/finance/receipts');
		case '/admin/finance/payments':
			return resolve('/admin/finance/payments');
		case '/admin/finance/transfers':
			return resolve('/admin/finance/transfers');
		case '/admin/finance/membership-settings':
			return resolve('/admin/finance/membership-settings');
		case '/admin/finance/payment-processor':
			return resolve('/admin/finance/payment-processor');
		case '/admin/finance/guide':
			return resolve('/admin/finance/guide');
		case '/admin/council':
			return resolve('/admin/council');
		case '/admin/users':
			return resolve('/admin/users');
		case '/admin/notifications':
			return resolve('/admin/notifications');
		case '/admin/parental-consent':
			return resolve('/admin/parental-consent');
		case '/audit':
			return resolve('/audit');
		case '/applications':
			return resolve('/applications');
		case '/admin/orgo-sync':
			return resolve('/admin/orgo-sync');
		case '/activities':
			return resolve('/activities');
		case '/finance':
			return resolve('/finance');
		case '/finance/documents':
			return resolve('/finance/documents');
		case '/info/calendar':
			return resolve('/info/calendar');
		case '/info/statut':
			return resolve('/info/statut');
		case '/programe/regulamente':
			return resolve('/programe/regulamente');
		case '/sediu/inventar':
			return resolve('/sediu/inventar');
		case '/sediu/regulament':
			return resolve('/sediu/regulament');
		case '/sediu/orar':
			return resolve('/sediu/orar');
	}
};

export const activityHref = (activityId: number) => resolve(`/activities/${activityId}`);
export const financeHref = (activityId: number) => resolve(`/activities/${activityId}/finance`);
export const kitchenHref = (activityId: number) => resolve(`/activities/${activityId}/kitchen`);
export const parentalConsentHref = (activityId: number) =>
	resolve(`/activities/${activityId}/parental-consent`);
export const auditHref = (activityId: number) => resolve(`/activities/${activityId}/audit`);
export const settingsHref = (activityId: number) => resolve(`/activities/${activityId}/settings`);

export const isPathActive = (href: string, pathname: string) =>
	href === '/' || href === menuHref('/admin')
		? pathname === href
		: pathname === href || pathname.startsWith(`${href}/`);

export const groupHasActiveChild = (item: MenuItem, user: CurrentUser, pathname: string): boolean =>
	visibleChildren(item, user).some(
		(child) =>
			Boolean(child.href && isPathActive(menuHref(child.href), pathname)) ||
			Boolean(child.children && groupHasActiveChild(child, user, pathname))
	);

export const parseCurrentActivityId = (pathname: string) => {
	const [, section, activityId] = pathname.split('/');
	if (section !== 'activities') {
		return undefined;
	}

	const numericId = Number(activityId);
	return Number.isInteger(numericId) && numericId > 0 ? numericId : undefined;
};

export const hasDepartment = (activity: SidebarActivity, department: SidebarActivityDepartment) =>
	activity.departments.includes(department);

export const canViewActivityAudit = (activity: SidebarActivity, user: CurrentUser) =>
	managesActivity(activity, user) || hasRole(user, 'finance_manager') || hasOperationalAccess(user);

export const canManageActivity = (activity: SidebarActivity, user: CurrentUser) =>
	managesActivity(activity, user) || hasOperationalAccess(user);

const formatDate = (value?: string) =>
	value
		? new Intl.DateTimeFormat('ro-RO', { dateStyle: 'medium' }).format(new Date(value))
		: undefined;

export const activitySubtitle = (activity: SidebarActivity) => {
	const details = [
		activityTypeLabels[activity.type],
		activityStatusLabels[activity.status],
		formatDate(activity.startDate),
		activity.location
	].filter(Boolean);

	return details.join(' · ');
};

export const routeTitle = (pathname: string) => {
	if (pathname === '/') return 'Acasă';
	if (pathname.startsWith('/cotizatie')) return 'Cotizație';
	if (pathname === '/activities/new') return 'Activitate nouă';
	if (pathname === '/activities') return 'Activități';
	if (pathname.startsWith('/finance/documents')) return 'Documente financiare';
	if (pathname === '/finance') return 'Panou financiar';
	if (pathname.startsWith('/audit')) return 'Audit';
	if (pathname.startsWith('/admin/notifications')) return 'Notificări';
	if (pathname.startsWith('/admin/parental-consent')) return 'Acorduri parentale';
	if (pathname.startsWith('/admin/members')) return 'Membri și unități';
	if (pathname.startsWith('/admin/adult-documents')) return 'Documente adulți';
	if (pathname.startsWith('/admin/users')) return 'Utilizatori';
	if (pathname.startsWith('/admin/finance/payment-processor')) return 'Procesatori de plăți';
	if (pathname.startsWith('/admin/finance/guide')) return 'Ghid financiar';
	if (pathname.startsWith('/admin/finance/membership-settings')) return 'Configurare cotizații';
	if (pathname.startsWith('/admin/finance/receipts')) return 'Încasări și alocări';
	if (pathname.startsWith('/admin/finance/payments')) return 'Plăți în curs';
	if (pathname.startsWith('/admin/finance/transfers')) return 'Transferuri naționale';
	if (pathname.startsWith('/admin/finance/membership')) return 'Membri și cotizații';
	if (pathname.startsWith('/admin/finance')) return 'Administrare financiară';
	if (pathname.startsWith('/admin')) return 'Administrare';
	if (pathname.startsWith('/profile/notifications')) return 'Setări notificări';
	if (pathname.startsWith('/profile')) return 'Profil';
	if (pathname.startsWith('/units')) return 'Membri și unități';
	if (pathname.startsWith('/info/calendar')) return 'Calendar';
	if (pathname.startsWith('/info/statut')) return 'Statut ONCR';
	if (pathname.startsWith('/programe/regulamente')) return 'Regulament ONCR';
	if (pathname.startsWith('/sediu/inventar')) return 'Inventar sediu';
	if (pathname.startsWith('/sediu/regulament')) return 'Regulament sediu';
	if (pathname.startsWith('/sediu/orar')) return 'Calendar sediu';
	if (pathname.startsWith('/user/docs')) return 'Documentație aplicație';
	if (pathname.startsWith('/user/feedback')) return 'Feedback';
	return 'Resurse';
};

const pageHeadings: Readonly<Record<string, string>> = {
	'/': 'Acasă',
	'/activities': 'Activități',
	'/activities/new': 'Pregătește o activitate nouă',
	'/admin': 'Administrare',
	'/admin/adult-documents': 'Documente adulți',
	'/admin/finance': 'Administrare financiară',
	'/admin/finance/guide': 'Ghid financiar',
	'/admin/finance/membership': 'Membri și cotizații',
	'/admin/finance/membership-settings': 'Configurare cotizații',
	'/admin/finance/payment-processor': 'Procesatori de plăți',
	'/admin/finance/payments': 'Plăți în curs',
	'/admin/finance/receipts': 'Încasări și alocări',
	'/admin/finance/transfers': 'Transferuri naționale',
	'/admin/notifications': 'Notificări',
	'/admin/parental-consent': 'Acorduri parentale',
	'/admin/users': 'Utilizatori',
	'/finance': 'Panou financiar',
	'/finance/documents': 'Documente financiare',
	'/info/calendar': 'Calendarul evenimentelor',
	'/info/statut': 'Statut ONCR 2025',
	'/profile/notifications': 'Setări notificări',
	'/programe/regulamente': 'Regulament ONCR 2025',
	'/sediu/inventar': 'Inventar sediu',
	'/sediu/orar': 'Programul sediului',
	'/sediu/regulament': 'Regulament Sediu',
	'/units': 'Membri și unități',
	'/user/docs': 'Documentație aplicație',
	'/user/feedback': 'Feedback'
};

export const pageHeading = (pathname: string): string | undefined =>
	pageHeadings[pathname.replace(/\/$/, '') || '/'];
