jest.mock('../membership/entities/admission-allocation.entity', () => ({
  AdmissionAllocation: 'admission-allocation',
}));
jest.mock('@mikro-orm/postgresql', () => ({ EntityManager: class {} }));
jest.mock('./entities/orgo-object-sync.entity', () => ({
  OrgoObjectJob: 'object-job',
  OrgoObjectLink: 'object-link',
}));
jest.mock('./entities/member.entity', () => ({
  LocalStructure: 'structure',
  ScoutMember: 'member',
  ScoutUnit: 'unit',
  ScoutSubunit: 'subunit',
  ScoutUnitSource: 'source',
  ScoutAssignment: 'assignment',
  ScoutNote: 'note',
  MemberSync: 'sync',
  MemberTransition: 'transition',
  MemberSettings: 'settings',
  MemberNotice: 'notice',
}));
jest.mock('../users/entities/user.entity', () => ({ User: 'user' }));
jest.mock('../users/entities/orgo-connection.entity', () => ({
  OrgoConnection: 'connection',
}));
jest.mock('../audit/entities/audit-entry.entity', () => ({
  AuditEntry: 'audit',
}));
jest.mock('../membership/entities/membership.entity', () => ({
  MembershipObligation: 'obligation',
  MembershipAllocation: 'allocation',
  MembershipPeriod: 'period',
  MembershipCheckout: 'checkout',
  MembershipReceipt: 'receipt',
}));
jest.mock('../auth/guards/auth.guard', () => ({
  AuthGuard: class {
    canActivate() {
      return true;
    }
  },
}));

jest.mock('./admissions.service', () => ({ AdmissionsService: class {} }));
import { Test } from '@nestjs/testing';
import type { ExecutionContext } from '@nestjs/common';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { MembersController } from './members.controller';
import { MembersService } from './members.service';
import { MemberOrgoService } from './orgo.service';
import { AdmissionsService } from './admissions.service';
import { AuthGuard } from '../auth/guards/auth.guard';
import { ConfigService } from '@nestjs/config';
import { UserRole } from '../users/entities/user-role.enum';
import { OrgoRequestError } from './orgo-sync';

type Row = Record<string, unknown>;
function fixture() {
  const tables: Record<string, Row[]> = {};
  const list = (name: string) => tables[name] ?? (tables[name] = []);
  const matches = (row: Row, filter: Row): boolean =>
    Object.entries(filter).every(([key, value]) => {
      if (key === '$or') return (value as Row[]).some((f) => matches(row, f));
      const actual =
        row[key] ??
        (key === 'structureId'
          ? 'cluj'
          : key === 'structureConfirmed'
            ? false
            : null);
      if (value && typeof value === 'object') {
        const op = value as Row;
        if ('$ne' in op) return actual !== op.$ne;
        if ('$in' in op) return (op.$in as unknown[]).includes(actual);
        if ('$ilike' in op)
          return (
            typeof actual === 'string' &&
            typeof op.$ilike === 'string' &&
            actual.toLowerCase() === op.$ilike.toLowerCase()
          );
      }
      return actual === value;
    });
  const em = {
    find: (name: string, filter: Row = {}) => {
      if (name === 'assignment')
        for (const row of list(name)) row.actorId ??= 2;
      return Promise.resolve(list(name).filter((r) => matches(r, filter)));
    },
    findOne: (name: string, filter: Row) =>
      Promise.resolve(list(name).find((r) => matches(r, filter)) ?? null),
    findOneOrFail: (name: string, filter: Row) => {
      const r = list(name).find((r) => matches(r, filter));
      if (!r) throw Error(`Missing fixture ${name}`);
      return Promise.resolve(r);
    },
    count: (name: string, filter: Row) =>
      Promise.resolve(list(name).filter((r) => matches(r, filter)).length),
    create: (name: string, data: Row) => {
      const r = {
        id: randomUUID(),
        revision: 1,
        remote: {},
        status: 'active',
        canEdit: false,
        canSeeFees: false,
        canSeeSensitive: false,
        ...data,
      };
      list(name).push(r);
      return r;
    },
    transactional: async <T>(fn: (tx: unknown) => Promise<T>) => {
      const before = structuredClone(tables);
      try {
        return await fn(em);
      } catch (error) {
        for (const key of Object.keys(tables)) {
          const old = before[key] ?? [];
          const restored = old.map((saved) => {
            const current = tables[key].find((r) => r.id === saved.id);
            if (!current) return saved;
            for (const field of Object.keys(current)) delete current[field];
            Object.assign(current, saved);
            return current;
          });
          tables[key] = restored;
        }
        throw error;
      }
    },
    execute: () => Promise.resolve([]),
    clear: () => {},
    flush: async () => {},
    fork: () => em,
  };
  return { tables, list, em: em as unknown as EntityManager };
}

describe('approved local access for adults from other centers', () => {
  let f: ReturnType<typeof fixture>;
  let orgo: MemberOrgoService;
  let members: MembersService;
  let remote: Row;
  let reads: jest.SpiedFunction<MemberOrgoService['serverRequest']>;
  const admin = { id: 1, displayName: 'Admin', roles: [UserRole.SuperAdmin] };
  const visitor = { id: 2, displayName: 'Lider Deva', roles: [] };
  const unitId = randomUUID();
  beforeEach(() => {
    f = fixture();
    f.list('user').push({ id: 1, roles: [UserRole.SuperAdmin] });
    f.list('unit').push({
      id: unitId,
      branch: 'lideri',
      fixed: true,
      archived: false,
      structureId: 'cluj',
    });
    remote = {
      id: 99181,
      cardId: 'RO-99181',
      firstName: 'Lider',
      lastName: 'Deva',
      dateBirth: '1990-01-02',
      localCenter: { id: 9, name: 'Deva' },
      type: { id: 42, name: 'Lideri' },
      status: 'ACTIVE',
      userRoles: [],
    };
    members = new MembersService(f.em);
    orgo = new MemberOrgoService(
      f.em,
      new ConfigService({
        ORGO_API_TOKEN: 'synthetic',
        ORGO_LOCAL_CENTER_ID: '7',
        ORGO_OAUTH_BASE_URL: 'https://orgo.example.test',
      }),
      members,
    );
    reads = jest.spyOn(orgo, 'serverRequest').mockImplementation((path) => {
      if (path === '/api/v1/users/99181')
        return Promise.resolve(structuredClone(remote));
      if (path.includes('cardId='))
        return Promise.resolve({ 'hydra:member': [structuredClone(remote)] });
      return Promise.resolve({ 'hydra:member': [] });
    });
  });
  const approve = async () => {
    const preview = await orgo.previewLocalAccess(admin, {
      identifier: 'RO-99181',
    });
    return orgo.grantLocalAccess(admin, {
      identifier: '99181',
      version: preview.version,
      category: 'lideri',
      reason: 'Lider la temerari în Cluj',
    });
  };
  const login = async () => {
    f.list('user').push({ id: 2, roles: [], memberAccessDisabled: false });
    f.list('connection').push({ user: { id: 2 }, orgoUserId: 99181 });
    return orgo.verifyIdentity('99181');
  };

  it('previews exact identity without creating a member and denies a forged privileged actor', async () => {
    expect(
      await orgo.previewLocalAccess(admin, { identifier: 'RO-99181' }),
    ).toMatchObject({
      name: 'Lider Deva',
      orgoId: 99181,
      localCenterName: 'Deva',
    });
    expect(f.list('member')).toHaveLength(0);
    f.list('user')[0].roles = [UserRole.Admin];
    reads.mockClear();
    await expect(
      orgo.previewLocalAccess(admin, { identifier: '99181' }),
    ).rejects.toThrow('superadministratorii');
    expect(reads).not.toHaveBeenCalled();
  });

  it.each([
    { status: 'INACTIVE' },
    { dateBirth: null },
    { dateBirth: '2020-01-01' },
    { localCenter: { id: 7, name: 'Cluj' } },
    { localCenter: {} },
  ])(
    'does not approve an ineligible or incomplete source: %j',
    async (changes) => {
      Object.assign(remote, changes);
      await expect(approve()).rejects.toThrow();
      expect(f.list('member')).toHaveLength(0);
    },
  );

  it('rejects stale confirmation and never creates duplicate local identities', async () => {
    const preview = await orgo.previewLocalAccess(admin, {
      identifier: '99181',
    });
    remote.lastName = 'Schimbat';
    await expect(
      orgo.grantLocalAccess(admin, {
        identifier: '99181',
        version: preview.version,
        category: 'lideri',
        reason: 'Cluj',
      }),
    ).rejects.toThrow('s-au schimbat');
    await approve();
    await expect(approve()).rejects.toThrow('deja acces');
    expect(f.list('member')).toHaveLength(1);
  });

  it('approves before first login, binds only the verified ID and grants no elevated role', async () => {
    const { id } = await approve();
    const m = f.list('member')[0];
    expect(m).toMatchObject({
      id,
      orgoId: 99181,
      localAccessEnabled: true,
      status: 'active',
      structureId: 'cluj',
      structureConfirmed: true,
      category: 'lideri',
      remote: { localCenterId: 9 },
    });
    expect(m.accountId).toBeUndefined();
    await login();
    expect(m.accountId).toBe(2);
    expect(f.list('user')[1]).toMatchObject({
      roles: [],
      memberAccessDisabled: false,
    });
    expect(f.list('assignment')).toHaveLength(0);
    expect((await members.access(f.em, visitor, m as never)).read).toBe(true);
    expect((await orgo.localAccessList(admin))[0]).toMatchObject({
      enabled: true,
      hasAccount: true,
      localCenterName: 'Deva',
    });
    expect(f.list('audit')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'members.local-access-granted',
          actorId: 1,
        }),
      ]),
    );
    expect(
      reads.mock.calls.every(
        (call) => call[1] === undefined || call[1] === 'GET',
      ),
    ).toBe(true);
  });

  it('keeps approval and local mandates across a full refresh without importing Deva mandates', async () => {
    const { id } = await approve();
    await login();
    await members.assignment(admin, id, {
      role: 'leader',
      unitId,
      canEdit: true,
    });
    const mandate = f.list('assignment')[0];
    expect(f.list('sync')[0].state).toBe('local-only');
    remote.userRoles = [{ role: { id: 8 }, unit: { id: 9 } }];
    remote.lastName = 'Actualizat';
    expect(await orgo.refreshProfiles()).toMatchObject({ updated: 1 });
    expect(f.list('member')[0]).toMatchObject({
      name: 'Lider Actualizat',
      status: 'active',
      localAccessEnabled: true,
      category: 'lideri',
    });
    expect(mandate.endedAt).toBeUndefined();
    expect(f.list('assignment')).toHaveLength(1);
  });

  it('revokes an existing session, ends mandates and cannot restore them through login or reapproval', async () => {
    const { id } = await approve();
    await login();
    await members.assignment(admin, id, {
      role: 'leader',
      unitId,
      canEdit: true,
    });
    const m = f.list('member')[0];
    await orgo.revokeLocalAccess(admin, id);
    expect(m).toMatchObject({ status: 'review', localAccessEnabled: false });
    expect(f.list('user')[1].memberAccessDisabled).toBe(true);
    expect(Number(f.list('assignment')[0].endedAt)).toBeGreaterThan(0);
    expect(await orgo.verifyIdentity('99181')).toBeNull();
    expect((await members.access(f.em, visitor, m as never)).edit).toBe(false);
    await expect(
      members.lifecycle(admin, id, { action: 'reactivate' }),
    ).rejects.toThrow('Acces din alte centre');
    await approve();
    expect(f.list('member')).toHaveLength(1);
    expect(f.list('user')[1]).toMatchObject({
      roles: [],
      memberAccessDisabled: false,
    });
    expect(Number(f.list('assignment')[0].endedAt)).toBeGreaterThan(0);
    expect(f.list('audit')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: 'members.local-access-revoked' }),
      ]),
    );
  });

  it('disables an approved person when their source status becomes inactive', async () => {
    await approve();
    await login();
    remote.status = 'INACTIVE';
    await orgo.verifyIdentity('99181');
    expect(f.list('member')[0]).toMatchObject({
      localAccessEnabled: true,
      status: 'inactive',
    });
    expect(f.list('user')[1].memberAccessDisabled).toBe(true);
  });

  it('keeps every other person from Deva excluded', async () => {
    expect(await orgo.verifyIdentity('99181')).toBeNull();
    expect(f.list('member')).toHaveLength(0);
  });

  it('preserves approval on source failure but disables an identity confirmed missing', async () => {
    const { id } = await approve();
    await login();
    await members.assignment(admin, id, {
      role: 'leader',
      unitId,
      canEdit: true,
    });
    reads.mockRejectedValueOnce(new OrgoRequestError(403));
    await expect(orgo.verifyIdentity('99181')).rejects.toThrow(
      'nu este disponibilă',
    );
    expect(f.list('member')[0]).toMatchObject({
      status: 'active',
      localAccessEnabled: true,
    });
    expect(f.list('assignment')[0].endedAt).toBeUndefined();
    reads.mockRejectedValueOnce(new OrgoRequestError(404));
    expect(await orgo.verifyIdentity('99181')).toBeNull();
    expect(f.list('member')[0]).toMatchObject({
      status: 'inactive',
      localAccessEnabled: true,
    });
    expect(f.list('user')[1].memberAccessDisabled).toBe(true);
  });

  it('enforces access administration at the API boundary', async () => {
    const module = await Test.createTestingModule({
      controllers: [MembersController],
      providers: [
        { provide: MembersService, useValue: members },
        { provide: MemberOrgoService, useValue: orgo },
        { provide: AdmissionsService, useValue: {} },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue({
        canActivate: (ctx: ExecutionContext) => {
          ctx.switchToHttp().getRequest<{ user: unknown }>().user = visitor;
          return true;
        },
      })
      .compile();
    const app = module.createNestApplication();
    await app.init();
    try {
      const server = app.getHttpServer() as Server;
      await request(server).get('/members/local-access').expect(403);
      await request(server)
        .post('/members/local-access/preview')
        .send({ identifier: '99181' })
        .expect(403);
      await request(server)
        .post('/members/local-access/grant')
        .send({ identifier: '99181' })
        .expect(403);
      await request(server)
        .post(`/members/local-access/${randomUUID()}/revoke`)
        .send({})
        .expect(403);
      expect(reads).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});
