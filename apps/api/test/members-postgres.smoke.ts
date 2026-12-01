import {
  MemberApplication,
  MemberGuardian,
} from '../src/modules/members/entities/member-application.entity';
import { randomUUID } from 'node:crypto';
import { verifyExternalLocalAccess } from './external-local-access.postgres';
import { AdmissionsService } from '../src/modules/members/admissions.service';
import { OrgoTokenService } from '../src/modules/auth/orgo-token.service';
import { OrgoConnection } from '../src/modules/users/entities/orgo-connection.entity';
import { emptyProfile } from '../src/modules/members/member.types';
import { ConfigService } from '@nestjs/config';
import { MemberOrgoService } from '../src/modules/members/orgo.service';
import { MembershipService } from '../src/modules/membership/membership.service';
import {
  MembershipPeriod,
  MembershipObligation,
  MembershipReceipt,
  MembershipAllocation,
} from '../src/modules/membership/entities/membership.entity';
import { AdmissionAllocation } from '../src/modules/membership/entities/admission-allocation.entity';
import {
  admissionEvidence,
  receiptAllocated,
} from '../src/modules/membership/admission-ledger';
import { BASELINE_PLANS } from '../src/modules/membership/membership.rules';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { MikroORM } from '@mikro-orm/postgresql';
import { createMikroOrmOptions } from '../src/config/database.config';
import { User } from '../src/modules/users/entities/user.entity';
import { UserRole } from '../src/modules/users/entities/user-role.enum';
import { MembersService } from '../src/modules/members/members.service';
import {
  ScoutMember,
  ScoutUnit,
  ScoutAssignment,
  MemberSync,
  MemberFamilyLink,
} from '../src/modules/members/entities/member.entity';

async function main() {
  // This script only runs against a disposable database, never a production URL.
  const url = new URL(process.env.DATABASE_URL ?? '');
  assert.equal(url.pathname, '/scoutscluj_test');
  assert.ok(['localhost', '127.0.0.1'].includes(url.hostname));
  const orm = await MikroORM.init({
    ...createMikroOrmOptions(),
    preferTs: true,
  });
  try {
    await orm.migrator.up({ to: 'Migration20261025000100' });
    const legacyEm = orm.em.fork();
    // Historical rows precede the current entity's additive approval columns.
    const legacyInactive = { id: randomUUID() };
    const legacySuspended = { id: randomUUID() };
    for (const [member, orgoId, status] of [
      [legacyInactive, 88887, 'INACTIVE'],
      [legacySuspended, 88886, 'SUSPENDED'],
    ] as const)
      await legacyEm.execute(
        `insert into scout_members (id, orgo_id, name, status, profile, remote, created_at, updated_at)
       values (?, ?, ?, 'review', ?::jsonb, ?::jsonb, now(), now())`,
        [
          member.id,
          orgoId,
          'Legacy fixture',
          JSON.stringify(emptyProfile()),
          JSON.stringify({ status }),
        ],
      );
    await orm.migrator.up();
    assert.equal(
      (await orm.em.fork().findOneOrFail(ScoutMember, legacyInactive.id))
        .status,
      'inactive',
    );
    assert.equal(
      (await orm.em.fork().findOneOrFail(ScoutMember, legacySuspended.id))
        .status,
      'suspended',
    );
    assert.equal((await orm.migrator.up()).length, 0);
    const em = orm.em.fork();
    const account = em.create(User, {
      displayName: 'Test administrator',
      roles: [UserRole.Admin],
      centralMemberAdmin: true,
    });
    await em.flush();
    em.create(OrgoConnection, {
      user: account,
      orgoUserId: null,
      profile: {},
    });
    await em.flush();
    const tokenConfig = new ConfigService({
      ORGO_TOKEN_ENCRYPTION_KEY: 'ab'.repeat(32),
      ORGO_OAUTH_BASE_URL: 'https://orgo.example.test',
    });
    await new OrgoTokenService(em, tokenConfig).capture(account.id, {
      access_token: 'synthetic-worker-token',
    });
    const previousFetch = global.fetch;
    let tokenRequests = 0;
    global.fetch = (_url, init) => {
      assert.equal(
        new Headers(init?.headers).get('Authorization'),
        'Bearer synthetic-worker-token',
      );
      tokenRequests++;
      return Promise.resolve(
        new Response('{}', { status: tokenRequests === 1 ? 200 : 401 }),
      );
    };
    try {
      // Deliberately use the global EM without RequestContext, as the scheduled worker does.
      const tokens = new OrgoTokenService(orm.em, tokenConfig);
      assert.equal(
        (
          await tokens.memberRequest(account.id, '/api/v1/users/99111', {
            method: 'GET',
          })
        ).status,
        200,
      );
      assert.equal(
        (
          await tokens.memberRequest(account.id, '/api/v1/users/99111', {
            method: 'GET',
          })
        ).status,
        401,
      );
      assert.equal(
        (
          await orm.em
            .fork()
            .findOneOrFail(OrgoConnection, { user: account.id })
        ).apiTokenEncrypted,
        null,
      );
    } finally {
      global.fetch = previousFetch;
    }
    em.create(ScoutMember, {
      accountId: account.id,
      name: 'Test central administrator',
      structureId: 'cluj',
      structureConfirmed: true,
      category: 'lideri',
      profile: {
        email: '',
        phone: '',
        parentName: '',
        parentPhone: '',
        parentEmail: '',
        emergencyName: '',
        emergencyPhone: '',
        medical: '',
        allergies: '',
        medication: '',
        dietary: '',
        needs: '',
      },
      birthDate: '1990-01-01',
    });
    await em.flush();
    const actor = {
      id: account.id,
      displayName: account.displayName,
      roles: account.roles,
    };
    const service = () => new MembersService(orm.em.fork());
    const unit = await em.findOneOrFail(ScoutUnit, {
      fixed: true,
      structureId: 'cluj',
      branch: 'temerari',
    });
    assert.equal(await em.count(ScoutUnit, { fixed: true }), 14);
    await assert.rejects(
      service().createUnit(actor, { name: 'No new unit', branch: 'temerari' }),
    );
    const group = await service().createUnit(actor, {
      name: 'Grupa test',
      parentId: unit.id,
    });
    const otherGroup = await service().createUnit(actor, {
      name: 'Grupa destinație test',
      parentId: unit.id,
    });
    const member = await service().createMember(actor, {
      kind: 'beneficiary',
      name: 'Membru test PostgreSQL',
      birthDate: '2013-01-01',
      grade: 7,
      unitId: unit.id,
      groupId: group.id,
    });
    const reader = orm.em.fork();
    const saved = await reader.findOneOrFail(ScoutMember, member.id);
    assert.equal(saved.groupId, group.id);
    assert.equal(await reader.count(MemberSync, { memberId: member.id }), 1);
    const selection = {
      members: [{ id: member.id, revision: saved.revision }],
      changes: { kind: 'grade', grade: 7 },
    };
    const preview = await service().bulk(actor, selection);
    await reader.refresh(saved);
    assert.equal(saved.revision, selection.members[0].revision);
    assert.equal(await reader.count(MemberSync, { memberId: member.id }), 1);
    await service().bulk(actor, {
      ...selection,
      confirm: true,
      version: preview.version,
    });
    await reader.refresh(saved);
    assert.equal(saved.revision, selection.members[0].revision + 1);
    await assert.rejects(
      service().bulk(actor, {
        ...selection,
        confirm: true,
        version: preview.version,
      }),
      /Selecția s-a schimbat/,
    );
    await service().updateMember(actor, member.id, {
      revision: saved.revision,
      profile: { medical: 'Date medicale de test' },
    });
    await assert.rejects(
      service().updateMember(actor, member.id, {
        revision: saved.revision,
        profile: { medical: 'Versiune veche' },
      }),
      /Fișa s-a schimbat/,
    );
    await service().transfer(actor, member.id, {
      unitId: unit.id,
      groupId: otherGroup.id,
    });
    await service().lifecycle(actor, member.id, { action: 'withdraw' });
    assert.equal(
      await reader.count(ScoutAssignment, {
        memberId: member.id,
        endedAt: null,
      }),
      0,
    );
    await service().lifecycle(actor, member.id, {
      action: 'reactivate',
      unitId: unit.id,
      groupId: group.id,
    });
    reader.clear();
    const returned = await reader.findOneOrFail(ScoutMember, member.id);
    assert.equal(returned.status, 'active');
    assert.equal(returned.profile.medical, 'Date medicale de test');
    assert.equal(
      await reader.count(ScoutAssignment, {
        memberId: member.id,
        role: 'beneficiary',
        endedAt: null,
      }),
      1,
    );
    const floresti = await em.findOneOrFail(ScoutUnit, {
      fixed: true,
      structureId: 'floresti',
      branch: 'temerari',
    });
    await service().transfer(actor, member.id, {
      unitId: floresti.id,
      structureId: 'floresti',
    });
    reader.clear();
    assert.equal(
      (await reader.findOneOrFail(ScoutMember, member.id)).structureId,
      'floresti',
    );
    const localAccount = reader.create(User, {
      displayName: 'Responsabil Florești',
      roles: [],
    });
    await reader.flush();
    const localMember = await service().createMember(actor, {
      name: 'Adult Florești test',
      unitId: (
        await em.findOneOrFail(ScoutUnit, {
          fixed: true,
          structureId: 'floresti',
          branch: 'voluntari',
        })
      ).id,
      kind: 'adult',
      birthDate: '1990-01-01',
      structureId: 'floresti',
    });
    const local = await reader.findOneOrFail(ScoutMember, localMember.id);
    local.accountId = localAccount.id;
    await reader.flush();
    await service().assignment(actor, local.id, {
      role: 'structure_admin',
      structureId: 'floresti',
    });
    const localActor = {
      id: localAccount.id,
      displayName: localAccount.displayName,
      roles: [],
    };
    const dashboard = await service().dashboard(localActor);
    assert.equal(dashboard.admin, false);
    assert.ok(dashboard.units.every((u) => u.structureId === 'floresti'));
    await assert.rejects(
      service().createUnit(localActor, {
        name: 'Forbidden',
        branch: 'lupisori',
        structureId: 'cluj',
      }),
    );
    const period = reader.create(MembershipPeriod, {
      name: 'Adeziuni test',
      startsOn: '2026-09-01',
      endsOn: '2027-08-31',
      prices: BASELINE_PLANS,
    });
    await reader.flush();
    const obligation = reader.create(MembershipObligation, {
      periodId: period.id,
      orgoUserId: 77777,
      memberName: 'Membru Florești',
      plan: 'normal',
      totalBani: 30000,
      nationalBani: 15000,
      verificationNote: 'Identitate verificată',
    });
    await reader.flush();
    const finance = () =>
      new MembershipService(
        orm.em.fork(),
        undefined as never,
        undefined as never,
        undefined as never,
        undefined as never,
      );
    const receipt = await finance().bankReceipt(actor, {
      periodId: period.id,
      amountBani: 20500,
      reference: 'PG-MIXED',
      receivedOn: '2026-10-20',
      note: 'Extras',
      allocations: [
        {
          purpose: 'admission',
          orgoUserId: 77777,
          amountBani: 10500,
          note: 'Adeziune',
        },
        {
          purpose: 'membership',
          obligationId: obligation.id,
          amountBani: 10000,
          note: 'Cotizație',
        },
      ],
    });
    assert.equal(await receiptAllocated(orm.em.fork(), receipt.id), 20500);
    assert.equal((await admissionEvidence(orm.em.fork(), 77777)).paid, true);
    assert.equal(
      await reader.count(MembershipAllocation, { receiptId: receipt.id }),
      1,
    );
    await assert.rejects(
      finance().reconcileReceipt(actor, receipt.id, {
        refundedBani: 1,
        note: 'Restituire',
      }),
    );
    const admission = await reader.findOneOrFail(AdmissionAllocation, {
      receiptId: receipt.id,
    });
    await finance().reverseAdmission(actor, admission.id, {
      note: 'Corecție verificată',
    });
    await finance().reconcileReceipt(actor, receipt.id, {
      refundedBani: 10500,
      note: 'Restituire',
    });
    assert.equal((await admissionEvidence(orm.em.fork(), 77777)).paid, false);
    // Independent connections race for the same receipt, sharing one database lock.
    const race = await finance().bankReceipt(actor, {
      periodId: period.id,
      amountBani: 10500,
      reference: 'PG-RACE',
      receivedOn: '2026-10-20',
      note: 'Extras',
    });
    const attempts = await Promise.allSettled(
      [1, 2].map(() =>
        finance().allocateAdmission(actor, {
          receiptId: race.id,
          orgoUserId: 77777,
          amountBani: 10500,
          note: 'Adeziune',
        }),
      ),
    );
    assert.equal(attempts.filter((a) => a.status === 'fulfilled').length, 1);
    assert.equal(await receiptAllocated(orm.em.fork(), race.id), 10500);
    // A later invalid allocation rolls back the receipt and earlier allocations together.
    await assert.rejects(
      finance().bankReceipt(actor, {
        periodId: period.id,
        amountBani: 500,
        reference: 'PG-ROLLBACK',
        receivedOn: '2026-10-20',
        note: 'Extras',
        allocations: [
          {
            purpose: 'membership',
            obligationId: obligation.id,
            amountBani: 100,
            note: 'Cotizație',
          },
          {
            purpose: 'admission',
            orgoUserId: 999999,
            amountBani: 400,
            note: 'Identitate inexistentă',
          },
        ],
      }),
    );
    assert.equal(
      await reader.count(MembershipReceipt, { reference: 'PG-ROLLBACK' }),
      0,
    );
    // Exercise the new schema and refresh transaction against real PostgreSQL in CI.
    const originalFetch = global.fetch;
    try {
      global.fetch = (input) => {
        const url = new URL(input instanceof Request ? input.url : input);
        const row = {
          id: 88888,
          fullName: 'Membru sincronizat',
          status: 'ACTIVE',
          localCenter: { id: 7 },
          type: { id: 39, name: 'Temerar' },
          feeTenantProductPrice: {
            '@id': '/api/v1/product_prices/100',
            name: 'Normală',
          },
        };
        const roster = [
          row,
          {
            ...row,
            id: 88889,
            fullName: 'New inactive fixture',
            status: 'INACTIVE',
          },
          {
            ...row,
            id: 88890,
            fullName: 'New suspended fixture',
            status: 'SUSPENDED',
          },
        ];
        const detail = roster.find((item) =>
          url.pathname.endsWith('/' + item.id),
        );
        const body =
          url.pathname === '/api/v1/users'
            ? { 'hydra:member': roster, 'hydra:totalItems': roster.length }
            : detail
              ? detail
              : url.pathname === '/api/v1/tenants'
                ? {
                    'hydra:member': [
                      {
                        settingFeatures: { fees: { productUuid: 'test-fees' } },
                      },
                    ],
                  }
                : url.pathname === '/api/v1/products/test-fees'
                  ? {
                      productPrices: [
                        {
                          '@id': '/api/v1/product_prices/100',
                          name: 'Normală',
                        },
                        { '@id': '/api/v1/product_prices/102', name: 'Fam 2' },
                      ],
                    }
                  : { 'hydra:member': [] };
        return Promise.resolve(
          new Response(JSON.stringify(body), { status: 200 }),
        );
      };
      const adapter = () =>
        new MemberOrgoService(
          orm.em.fork(),
          new ConfigService({
            ORGO_API_TOKEN: 'synthetic-test-token',
            ORGO_LOCAL_CENTER_ID: '7',
            ORGO_OAUTH_BASE_URL: 'https://orgo.example.test',
          }),
          service(),
        );
      await adapter().refreshProfiles();
      const synced = await orm.em
        .fork()
        .findOneOrFail(ScoutMember, { orgoId: 88888 });
      assert.equal(synced.status, 'active');
      assert.equal(
        (await orm.em.fork().findOneOrFail(ScoutMember, { orgoId: 88889 }))
          .status,
        'inactive',
      );
      assert.equal(
        (await orm.em.fork().findOneOrFail(ScoutMember, { orgoId: 88890 }))
          .status,
        'suspended',
      );
      assert.equal(
        await orm.em.fork().count(ScoutAssignment, { memberId: synced.id }),
        0,
      );
      const revision = synced.revision;
      await adapter().refreshProfiles();
      assert.equal(
        await orm.em.fork().count(ScoutMember, { orgoId: 88888 }),
        1,
      );
      assert.equal(
        (await orm.em.fork().findOneOrFail(ScoutMember, { orgoId: 88888 }))
          .revision,
        revision,
      );
      period.active = true;
      const typedObligation = reader.create(MembershipObligation, {
        periodId: period.id,
        orgoUserId: 88888,
        memberName: 'Membru sincronizat',
        plan: 'normal',
        totalBani: 30000,
        nationalBani: 15000,
        verificationNote: 'Synthetic fee type test',
      });
      await reader.flush();
      const feeService = new MembershipService(
        orm.em.fork(),
        {} as never,
        {} as never,
        {} as never,
        {
          members: () =>
            Promise.resolve([
              {
                orgoUserId: 88888,
                memberName: 'Membru sincronizat',
                eligible: true,
                plan: 'normal',
                feePriceRef: '/api/v1/product_prices/100',
              },
            ]),
        } as never,
        undefined,
        adapter(),
      );
      const quote = await feeService.previewFeePlan(actor, typedObligation.id, {
        plan: 'fam2',
      });
      assert.equal(quote.canResolve, true);
      await feeService.changeFeePlan(actor, typedObligation.id, {
        plan: 'fam2',
        version: quote.version,
        note: 'Synthetic family discount',
      });
      assert.equal(
        (
          await orm.em
            .fork()
            .findOneOrFail(MembershipObligation, typedObligation.id)
        ).totalBani,
        15000,
      );
      assert.equal(
        await orm.em.fork().count(MemberSync, {
          memberId: synced.id,
          kind: 'fee-plan',
          state: 'pending',
        }),
        1,
      );
      await adapter().refreshProfiles();
      assert.equal(
        (await orm.em.fork().findOneOrFail(ScoutMember, synced.id)).orgoProfile
          .feeTenantProductPrice,
        '/api/v1/product_prices/102',
      );
    } finally {
      global.fetch = originalFetch;
    }
    const assignedUnit = await reader.findOneOrFail(ScoutUnit, {
      fixed: true,
      structureId: 'floresti',
      branch: 'exploratori',
    });
    const commonUnit = await reader.findOneOrFail(ScoutUnit, {
      fixed: true,
      structureId: 'floresti',
      branch: 'temerari',
    });
    const adultUnit = await reader.findOneOrFail(ScoutUnit, {
      fixed: true,
      structureId: 'floresti',
      branch: 'voluntari',
    });
    const adult = await service().createMember(actor, {
      name: 'Responsabil fără dată de promisiune',
      kind: 'adult',
      structureId: 'floresti',
      unitId: adultUnit.id,
      birthDate: '1990-01-01',
    });
    const subgroup = await service().createUnit(actor, {
      name: 'Patrula responsabilități test',
      branch: 'exploratori',
      parentId: assignedUnit.id,
      structureId: 'floresti',
    });
    await assert.rejects(
      service().assignment(actor, adult.id, {
        role: 'leader',
        unitId: assignedUnit.id,
      }),
    );
    await service().assignment(actor, adult.id, {
      role: 'leader',
      unitId: assignedUnit.id,
      groupId: subgroup.id,
    });
    assert.equal(
      (await orm.em.fork().findOneOrFail(ScoutMember, adult.id)).promiseDate,
      null,
    );
    await service().assignment(actor, adult.id, {
      role: 'helper',
      unitId: commonUnit.id,
    });
    await assert.rejects(
      service().assignment(actor, adult.id, {
        role: 'leader',
        unitId: assignedUnit.id,
        groupId: subgroup.id,
        promiseDate: '2100-01-01',
      }),
    );
    await assert.rejects(
      service().assignment(actor, adult.id, {
        role: 'helper',
        unitId: unit.id,
        groupId: group.id,
      }),
    );
    await assert.rejects(
      service().transfer(actor, adult.id, {
        unitId: unit.id,
        groupId: group.id,
      }),
    );
    const seniorUnit = await reader.findOneOrFail(ScoutUnit, {
      fixed: true,
      structureId: 'floresti',
      branch: 'seniori',
    });
    const senior = await service().createMember(actor, {
      name: 'Senior beneficiar test',
      kind: 'beneficiary',
      structureId: 'floresti',
      unitId: seniorUnit.id,
      birthDate: '2006-01-01',
    });
    await assert.rejects(
      service().assignment(actor, senior.id, {
        role: 'leader',
        unitId: assignedUnit.id,
        groupId: subgroup.id,
      }),
    );
    await orm.em
      .fork()
      .nativeUpdate(ScoutMember, { id: adult.id }, { grade: 9 });
    const snapshot = await orm.em.fork().findOneOrFail(ScoutMember, adult.id);
    await assert.rejects(
      service().updateMember(actor, adult.id, {
        revision: snapshot.revision,
        grade: 8,
      }),
    );
    const roster = await service().dashboard(actor);
    const adultRow = roster.members.find((row) => row.id === adult.id)!;
    assert.equal(adultRow.grade, null);
    assert(!adultRow.responsibilityUnitIds.includes(adultUnit.id));
    assert(adultRow.responsibilityUnitIds.includes(assignedUnit.id));
    assert(adultRow.responsibilityUnitIds.includes(commonUnit.id));
    console.log(
      'PASS optional leader promise, common-collective responsibilities, same-structure movement and adult grade exclusion',
    );
    // Approval must reserve each new family position under the same transaction lock.
    const familyEm = orm.em.fork();
    const parent = familyEm.create(ScoutMember, {
      name: 'Părinte familie test',
      structureId: assignedUnit.structureId,
      category: assignedUnit.branch,
      status: 'active',
      unitId: assignedUnit.id,
      profile: { ...emptyProfile(), email: ' FAMILY@example.test ' },
      orgoProfile: { feeTenantProductPrice: { id: 123, name: 'Socială' } },
    });
    const sibling = familyEm.create(ScoutMember, {
      name: 'Frate familie test',
      structureId: assignedUnit.structureId,
      category: assignedUnit.branch,
      status: 'inactive',
      unitId: assignedUnit.id,
      profile: emptyProfile(),
    });
    await familyEm.flush();
    familyEm.create(MemberGuardian, {
      memberId: sibling.id,
      name: 'Părinte',
      email: 'family@example.test',
      phone: '0700',
      relation: 'Părinte',
    });
    const makeApplication = (firstName: string) =>
      familyEm.create(MemberApplication, {
        requestKey: randomUUID(),
        unitId: assignedUnit.id,
        data: {
          registrationFor: 'other',
          firstName,
          lastName: 'Familie',
          birthDate: '2014-01-01',
          schooling: 'grade',
          grade: 6,
          gender: 'F',
          email: firstName.toLowerCase() + '@example.test',
          phone: '',
          forChild: true,
          guardianName: 'Părinte',
          guardianEmail: 'family@example.test',
          guardianPhone: '0700',
          guardianRelation: 'Părinte',
          structureId:
            assignedUnit.structureId === 'floresti' ? 'floresti' : 'cluj',
        },
      });
    const firstChild = makeApplication('Prima');
    const secondChild = makeApplication('ADoua');
    await familyEm.flush();
    const admissions = () =>
      new AdmissionsService(
        orm.em.fork(),
        service(),
        new MemberOrgoService(orm.em.fork(), new ConfigService({}), service()),
        new ConfigService({}),
      );
    const financialSnapshot = () =>
      orm.em
        .fork()
        .execute(
          "select (select coalesce(jsonb_agg(to_jsonb(o) order by o.id), '[]') from membership_obligations o) as obligations, (select coalesce(jsonb_agg(to_jsonb(r) order by r.id), '[]') from membership_receipts r) as receipts",
        );
    const beforeFinances = await financialSnapshot();
    const beforeParent = JSON.stringify(
      await orm.em.fork().findOneOrFail(ScoutMember, parent.id),
    );
    const versions = await Promise.all([
      admissions().previewFamily(actor, firstChild.id),
      admissions().previewFamily(actor, secondChild.id),
    ]);
    assert(versions.every((v) => v.plan === 'fam2' && v.count === 1));
    const approvals = await Promise.allSettled(
      [firstChild, secondChild].map((app, index) =>
        admissions().review(actor, app.id, {
          action: 'approve',
          revision: 1,
          familyVersion: versions[index].version,
        }),
      ),
    );
    assert.equal(approvals.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(approvals.filter((r) => r.status === 'rejected').length, 1);
    const loser = approvals[0].status === 'rejected' ? firstChild : secondChild;
    const nextPreview = await admissions().previewFamily(actor, loser.id);
    assert.equal(nextPreview.plan, 'fam3');
    await admissions().review(actor, loser.id, {
      action: 'approve',
      revision: 1,
      familyVersion: nextPreview.version,
    });
    const familyLinks = await orm.em.fork().find(MemberFamilyLink, {
      sourceApplicationId: { $in: [firstChild.id, secondChild.id] },
    });
    assert.deepEqual(familyLinks.map((l) => l.plan).sort(), ['fam2', 'fam3']);
    assert.equal(new Set(familyLinks.map((l) => l.ordinal)).size, 2);
    assert.equal(new Set(familyLinks.map((l) => l.familyId)).size, 1);
    assert.equal(
      JSON.stringify(await orm.em.fork().findOneOrFail(ScoutMember, parent.id)),
      beforeParent,
    );
    assert.equal(
      await orm.em.fork().count(MemberGuardian, {
        verifiedAccountId: { $ne: null },
        sourceApplicationId: { $in: [firstChild.id, secondChild.id] },
      }),
      0,
    );
    await assert.rejects(
      admissions().review(actor, firstChild.id, {
        action: 'approve',
        revision: 2,
        familyVersion: versions[0].version,
      }),
    );
    const privateLeader = { ...actor, roles: [] };
    const unauthorizedAdmissions = new AdmissionsService(
      orm.em.fork(),
      {
        admissionScope: () => Promise.resolve({ admin: false, unitIds: [] }),
      } as unknown as MembersService,
      {} as MemberOrgoService,
      new ConfigService({}),
    );
    await assert.rejects(
      unauthorizedAdmissions.previewFamily(privateLeader, firstChild.id),
    );
    // Only approved new accounts have their own price allocation; existing social rate is untouched.
    assert.equal(
      (
        await orm.em
          .fork()
          .findOneOrFail(MemberFamilyLink, { memberId: parent.id })
      ).plan,
      null,
    );
    assert.deepEqual(await financialSnapshot(), beforeFinances);
    console.log(
      'PASS guardian/member email matching, concurrent family allocations, private contacts and preserved existing rates',
    );
    await orm.em.fork().execute(
      `insert into member_applications (id, request_key, unit_id, data, created_at)
       select md5('photo-privacy-' || n)::uuid, md5('photo-request-' || n)::uuid, ?,
         '{"firstName":"Privacy fixture","lastName":"Test","photo":"data:image/png;base64,iVBORw0KGgo="}'::jsonb, now()
       from generate_series(1, 501) as n`,
      [assignedUnit.id],
    );
    const admissionService = new AdmissionsService(
      orm.em.fork(),
      service(),
      new MemberOrgoService(orm.em.fork(), new ConfigService({}), service()),
      new ConfigService({}),
    );
    assert.equal((await admissionService.pendingCount(actor)).count, 501);
    const applications = (await admissionService.list(actor))
      .applications as Array<{
      hasPhoto: boolean;
      data: Record<string, unknown>;
    }>;
    assert.equal(applications.length, 500);
    assert(applications.every((row) => row.hasPhoto && !('photo' in row.data)));
    console.log(
      'PASS application SQL photo projection and pending count beyond list limit',
    );
    console.log(
      'PostgreSQL migrations, scoped structures, admission allocation concurrency and transaction rollback checks passed.',
    );
    await verifyExternalLocalAccess(orm);
  } finally {
    await orm.close(true);
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
