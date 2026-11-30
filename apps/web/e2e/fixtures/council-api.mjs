// Synthetic council UI fixture: no production identities or external writes.
import { createServer } from 'node:http';
const memberId = '11111111-1111-4111-8111-111111111111';
const mandateId = '22222222-2222-4222-8222-222222222222';
let mandates = [];
createServer(async (req, res) => {
	const path = new URL(req.url, 'http://localhost').pathname;
	const token = /scoutscluj_session=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
	const superadmin = token === 'super';
	const council = token === 'council';
	const send = (value, status = 200) => {
		res.writeHead(status, { 'Content-Type': 'application/json' });
		res.end(JSON.stringify(value));
	};
	if (path === '/test/reset') {
		mandates = [];
		return send({ ok: true });
	}
	if (path === '/api/auth/me')
		return send({
			id: 1,
			displayName: 'Utilizator de test',
			roles: superadmin ? ['super_admin'] : council ? ['admin', 'finance_manager'] : [],
			councilMember: council
		});
	if (path === '/api/adult-documents/access') return send({ admin: superadmin || council });
	if (['/api/activities', '/api/activity-registrations/eligible'].includes(path)) return send([]);
	if (path === '/api/members/council') {
		if (!superadmin && !council) return send({ message: 'Acces interzis.' }, 403);
		return send({
			canManage: superadmin,
			mandates,
			candidates: superadmin && !mandates.length ? [{ id: memberId, name: 'Membru de test' }] : []
		});
	}
	if (path.startsWith(`/api/members/${memberId}/assignments`) && req.method === 'POST') {
		if (!superadmin) return send({ message: 'Acces interzis.' }, 403);
		let text = '';
		for await (const part of req) text += part;
		const body = JSON.parse(text || '{}');
		if (path.endsWith('/end')) mandates = [];
		else
			mandates = [
				{
					id: mandateId,
					memberId,
					name: 'Membru de test',
					active: true,
					expiresAt: body.expiresAt || null
				}
			];
		return send({ ok: true }, 201);
	}
	return send({ message: 'Fixture route missing' }, 404);
}).listen(3038, '127.0.0.1');
