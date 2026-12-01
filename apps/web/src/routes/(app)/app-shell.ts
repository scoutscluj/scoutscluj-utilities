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
