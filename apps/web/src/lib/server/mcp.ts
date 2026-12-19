import { apiFetch } from '$lib/server/api';
import { SESSION_COOKIE_NAME } from '$lib/server/cookies';
import type { RequestEvent } from '@sveltejs/kit';

export type Connection = { id: string; client: string; scope: string; expires: string };
export async function account<T>(
	event: RequestEvent,
	body: Record<string, unknown>,
	signal?: AbortSignal
): Promise<T | null> {
	const token = event.cookies.get(SESSION_COOKIE_NAME);
	if (!event.locals.user || !token) return null;
	const response = await apiFetch('/api/mcp/account', {
		method: 'POST',
		redirect: 'error',
		signal,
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
