import assert from 'node:assert/strict';
import { ConfigService } from '@nestjs/config';
import type { MikroORM } from '@mikro-orm/postgresql';
import { MemberOrgoService } from '../src/modules/members/orgo.service';
import { MembersService } from '../src/modules/members/members.service';
import {
  ScoutMember,
  ScoutUnit,
  ScoutSubunit,
  ScoutAssignment,
  MemberSync,
} from '../src/modules/members/entities/member.entity';
import { User } from '../src/modules/users/entities/user.entity';
import { UserRole } from '../src/modules/users/entities/user-role.enum';
import { UsersService } from '../src/modules/users/users.service';
import { OrgoConnection } from '../src/modules/users/entities/orgo-connection.entity';
import { PushSubscription } from '../src/modules/notifications/entities/push-subscription.entity';
import { AuditEntry } from '../src/modules/audit/entities/audit-entry.entity';

/** Called only by the isolated localhost scoutscluj_test smoke runner. */
export async function verifyExternalLocalAccess(orm: MikroORM) {
  const em = orm.em.fork();
  const root = em.create(User, {
    displayName: 'Local access test admin',
    roles: [UserRole.SuperAdmin],
  });
  const ordinary = em.create(User, {
    displayName: 'Local access ordinary',
    roles: [],
  });
  await em.flush();
  const actor = {
    id: root.id,
    displayName: root.displayName,
    roles: root.roles,
  };
  const config = new ConfigService({
    ORGO_API_TOKEN: 'synthetic-local-access-token',
    ORGO_LOCAL_CENTER_ID: '7',
    ORGO_OAUTH_BASE_URL: 'https://orgo.example.test',
  });
  const members = () => new MembersService(orm.em.fork());
  const service = () => new MemberOrgoService(orm.em.fork(), config, members());
  const users = () => {
    const tx = orm.em.fork();
    return new UsersService(
      tx.getRepository(User),
      tx.getRepository(OrgoConnection),
      tx.getRepository(PushSubscription),
      tx,
    );
  };
  const source: Record<string, unknown> = {
    id: 9979901,
    cardId: 'TEST-9979901',
    firstName: 'External',
    lastName: 'Leader',
    dateBirth: '1990-01-02',
    localCenter: { id: 9, name: 'Deva' },
    type: { id: 42, name: 'Lider' },
    status: 'ACTIVE',
    userRoles: [],
  };
  let missing = false;
  const previousFetch = global.fetch;
  let calls = 0;
  global.fetch = (input, init) => {
    calls++;
    assert.equal(
      init?.method,
      'GET',
      'Local approval must never write to another center',
    );
    assert.equal(
      new Headers(init?.headers).get('Api-Token'),
      'synthetic-local-access-token',
    );
    const url = new URL(
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    );
    const direct = url.pathname === '/api/v1/users/9979901';
    return Promise.resolve(
      new Response(
        JSON.stringify(
          direct
            ? source
            : {
                'hydra:member': url.searchParams.has('cardId') ? [source] : [],
              },
        ),
        { status: direct && missing ? 404 : 200 },
      ),
    );
  };
  try {
    await assert.rejects(
      service().previewLocalAccess(
        { ...actor, id: ordinary.id },
        { identifier: '9979901' },
      ),
      /superadministratorii/,
    );
    assert.equal(calls, 0);
    assert.equal(await service().verifyIdentity('9979901'), null);
    const preview = await service().previewLocalAccess(actor, {
      identifier: 'TEST-9979901',
    });
    assert.equal(
      await orm.em.fork().count(ScoutMember, { orgoId: 9979901 }),
      0,
    );
    const grant = {
      identifier: '9979901',
      version: preview.version,
      category: 'lideri',
      reason: 'Lider la temerari în Cluj',
    };
    const concurrent = await Promise.allSettled([
      service().grantLocalAccess(actor, grant),
      service().grantLocalAccess(actor, grant),
    ]);
    assert.equal(concurrent.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(
      await orm.em.fork().count(ScoutMember, { orgoId: 9979901 }),
      1,
    );
    let m = await orm.em.fork().findOneOrFail(ScoutMember, { orgoId: 9979901 });
    assert.equal(m.localAccessEnabled, true);
    assert.equal(m.accountId, null);
    assert.equal(m.remote.localCenterId, 9);
    const resolved = await users().resolveOrCreateFromOrgoProfile({
      id: 9979901,
      cardId: 'TEST-9979901',
      firstName: 'External',
      lastName: 'Leader',
      localCenter: { id: 9, name: 'Deva' },
    });
    await service().verifyIdentity('9979901');
    m = await orm.em.fork().findOneOrFail(ScoutMember, { id: m.id });
    assert.equal(m.accountId, resolved.user.id);
    const visitor = await users().currentUser(
      await orm.em.fork().findOneOrFail(User, { id: resolved.user.id }),
    );
    assert.deepEqual(visitor.roles, []);
    const unit = await orm.em.fork().findOneOrFail(ScoutUnit, {
      fixed: true,
      archived: false,
      branch: 'temerari',
      structureId: 'cluj',
    });
    const groups = await orm.em
      .fork()
      .findOne(ScoutSubunit, { parentId: unit.id, archived: false });
    await members().assignment(actor, m.id, {
      role: 'leader',
      unitId: unit.id,
      groupId: groups?.id,
      canEdit: true,
    });
    const assignment = await orm.em.fork().findOneOrFail(ScoutAssignment, {
      memberId: m.id,
      role: 'leader',
      endedAt: null,
    });
    assert.equal(
      (
        await orm.em
          .fork()
          .findOneOrFail(MemberSync, { memberId: m.id, kind: 'roles' })
      ).state,
      'local-only',
    );
    await service().refreshProfiles();
    assert.equal(
      (await orm.em.fork().findOneOrFail(ScoutAssignment, assignment.id))
        .endedAt,
      null,
    );
    assert.equal(
      (await orm.em.fork().findOneOrFail(ScoutMember, m.id)).localAccessEnabled,
      true,
    );
    await service().revokeLocalAccess(actor, m.id);
    assert.ok(
      (await orm.em.fork().findOneOrFail(ScoutAssignment, assignment.id))
        .endedAt,
    );
    await assert.rejects(
      users().currentUser(
        await orm.em.fork().findOneOrFail(User, { id: visitor.id }),
      ),
      /Accesul local este retras/,
    );
    assert.equal(await service().verifyIdentity('9979901'), null);
    const newPreview = await service().previewLocalAccess(actor, {
      identifier: '9979901',
    });
    await service().grantLocalAccess(actor, {
      ...grant,
      version: newPreview.version,
    });
    assert.ok(
      (await orm.em.fork().findOneOrFail(ScoutAssignment, assignment.id))
        .endedAt,
    );
    assert.deepEqual(
      (
        await users().currentUser(
          await orm.em.fork().findOneOrFail(User, { id: visitor.id }),
        )
      ).roles,
      [],
    );
    missing = true;
    assert.equal(await service().verifyIdentity('9979901'), null);
    assert.equal(
      (await orm.em.fork().findOneOrFail(User, { id: visitor.id }))
        .memberAccessDisabled,
      true,
    );
    assert.equal(
      await orm.em.fork().count(AuditEntry, {
        entityId: m.id,
        action: {
          $in: ['members.local-access-granted', 'members.local-access-revoked'],
        },
      }),
      3,
    );
    console.log(
      'PASS external local access migration, concurrent approval, first login, local-only mandates, refresh, session revocation and missing source identity',
    );
  } finally {
    global.fetch = previousFetch;
  }
}
