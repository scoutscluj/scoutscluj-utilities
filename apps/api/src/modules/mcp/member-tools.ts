import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { MembersService } from '../members/members.service';
import { AdmissionsService } from '../members/admissions.service';
import { MemberOrgoService } from '../members/orgo.service';
import { AdultDocumentsService } from '../adult-documents/adult-documents.service';
import { hasOperationalAccess } from '../auth/operational-access';
import type { CurrentUser } from '../users/users.types';
import {
  Registry,
  ensure,
  label,
  page,
  paging,
  pick,
  rows,
  uuid,
} from './tools';

const memberFields = 'id name structureId unitId groupId branch status';
const target = { memberId: uuid };
const unitFields = 'id name structureId parentId branch';
const application = (row: Record<string, unknown>) => ({
  ...pick(row, 'id unitId state revision'),
  ...pick(row.data, 'firstName lastName'),
});
@Injectable()
export class MemberTools {
  constructor(
    private readonly members: MembersService,
    private readonly admissions: AdmissionsService,
    private readonly orgo: MemberOrgoService,
    private readonly docs: AdultDocumentsService,
  ) {}
  async add(r: Registry, u: CurrentUser, origin: string) {
    const m = this.members,
      scope = await m.assistantScope(u);
    r.read(
      'unitati',
      'Unități și grupe vizibile.',
      paging,
      async ({ page: n }) => page((await m.dashboard(u)).units, unitFields, n),
    );
    r.read(
      'membri',
      'Caută în aria permisă. Cere alegerea unui rezultat exact înainte de acțiuni.',
      {
        ...paging,
        search: label.min(2).optional(),
        unitId: uuid.optional(),
        groupId: uuid.optional(),
      },
      async ({ search, unitId, groupId, page: n }) => {
        const list = (await m.dashboard(u)).members.filter(
          (x) =>
            (!unitId || x.unitId === unitId) &&
            (!groupId || x.groupId === groupId) &&
            (!search || x.name.toLowerCase().includes(search.toLowerCase())),
        );
        return {
          total: list.length,
          items: list.slice((n - 1) * 25, n * 25).map((x) => ({
            ...pick(x, memberFields),
            responsibilities: x.responsibilities.map((j) =>
              pick(j, 'role unitId groupId'),
            ),
          })),
        };
      },
    );
    if (scope.fees)
      r.read(
        'cotizatii_unitate',
        'Cotizațiile active vizibile din unitate sau grupă. Sumele sunt în bani.',
        {
          ...paging,
          unitId: uuid,
          groupId: uuid.optional(),
          outstanding: z.boolean().default(false),
        },
        async ({ page: n, unitId, groupId, outstanding }) => {
          const list = (await m.dashboard(u)).members.filter(
            (x) =>
              x.unitId === unitId &&
              (!groupId || x.groupId === groupId) &&
              x.feeSummary &&
              (!outstanding || x.feeSummary.remainingBani > 0),
          );
          return {
            total: list.length,
            page: n,
            items: list.slice((n - 1) * 25, n * 25).map((x) => ({
              ...pick(x, 'id name groupId'),
              ...pick(
                x.feeSummary,
                'period obligationId totalBani paidBani remainingBani',
              ),
            })),
          };
        },
      );
    if (scope.fees)
      r.read(
        'membru_cotizatii',
        'Soldurile vizibile ale membrului, în bani.',
        target,
        async ({ memberId }) =>
          (await m.memberFees(u, memberId))
            .slice(0, 25)
            .map((x) =>
              pick(
                x,
                'period periodId obligationId current totalBani paidBani remainingBani',
              ),
            ),
      );
    r.write(
      'membru_clasa',
      'Actualizează clasa școlară a unui membru.',
      { ...target, grade: z.int().min(0).max(12) },
      async ({ memberId, grade }) => {
        const { member, access } = await m.detail(u, memberId);
        ensure(access.edit || access.own);
        return {
          summary: pick(member, memberFields + ' grade revision'),
          execute: () =>
            m.updateMember(u, memberId, { revision: member.revision, grade }),
        };
      },
    );
    if (scope.edit)
      r.write(
        'membru_grupa',
        'Mută membrul într-o grupă din aceeași structură.',
        { ...target, unitId: uuid, groupId: uuid },
        async ({ memberId, unitId, groupId }) => {
          const { member, access } = await m.detail(u, memberId);
          ensure(member.unitId === unitId ? access.edit : access.transfer);
          const group = ensure(
            (await m.dashboard(u)).units.find(
              (x) =>
                x.id === groupId &&
                x.parentId === unitId &&
                x.structureId === member.structureId &&
                !x.archived,
            ),
          );
          return {
            summary: {
              ...pick(member, memberFields + ' revision'),
              destination: pick(group, unitFields),
            },
            execute: () => m.transfer(u, memberId, { unitId, groupId }),
          };
        },
      );
    if (hasOperationalAccess(u))
      r.read(
        'consiliu',
        'Mandate ale consiliului local.',
        paging,
        async ({ page: n }) =>
          page((await m.council(u)).mandates, 'name active expiresAt', n),
      );
    const link = origin + '/profile';
    r.read(
      'dosar_propriu',
      'Starea dosarului meu, fără fișiere.',
      {},
      async () => {
        const { dossier } = await this.docs.mine(u);
        return { ...pick(dossier, 'year complete'), link };
      },
    );
    if ((await this.docs.access(u)).admin) {
      r.read(
        'dosare_adulti',
        'Starea dosarelor adulților, fără documente.',
        { ...paging, search: label.optional() },
        async ({ page: n, search }) => {
          const list = await this.docs.list(u, {
            page: String(n),
            pageSize: '25',
            search,
          });
          return {
            ...pick(list, 'total year'),
            items: list.rows.map((row) => pick(row, 'memberId name complete')),
            link: origin + '/admin/adult-documents',
          };
        },
      );
    }
    if (scope.admin || scope.unitIds.length) {
      const applications = async () =>
        rows((await this.admissions.list(u)).applications).map(application);
      r.read(
        'admiteri',
        'Cereri de înscriere vizibile.',
        paging,
        async ({ page: n }) =>
          page(
            await applications(),
            'id unitId firstName lastName state revision',
            n,
          ),
      );
      r.write(
        'admitere_decizie',
        'Decide asupra cererii. Aprobarea poate trimite date către Orgo.',
        {
          applicationId: uuid,
          action: scope.admin
            ? z.enum(['approve', 'reject', 'needs-information'])
            : z.literal('approve'),
          reason: label.optional(),
        },
        async ({ applicationId, action, reason }) => {
          const row = ensure(
            (await applications()).find((x) => x.id === applicationId),
          );
          if (action !== 'approve') ensure(reason);
          const family = await this.admissions.previewFamily(u, applicationId);
          if (action === 'approve') ensure(!family.requiresSelection);
          return {
            summary: { ...row, ...pick(family, 'version plan count') },
            execute: () =>
              this.admissions.review(u, applicationId, {
                revision: row.revision,
                action,
                reason,
                familyVersion: family.version,
              }),
          };
        },
      );
    }
    if (scope.admin) {
      r.read(
        'orgo_stare',
        'Starea actualizării registrului local din Orgo.',
        {},
        async () => {
          const { state, lastSucceededAt } = await this.orgo.refreshStatus(u);
          return {
            state,
            lastSucceededAt: lastSucceededAt?.toISOString() ?? null,
          };
        },
      );
      r.write(
        'orgo_actualizeaza',
        'Pornește actualizarea registrului local din Orgo. Verifică ulterior cu orgo_stare.',
        {},
        () =>
          Promise.resolve({
            summary: null,
            execute: async () => {
              const { state } = await this.orgo.refresh(u);
              return { state, success: state !== 'failed' };
            },
          }),
        true,
      );
      r.read(
        'orgo_sincronizari',
        'Operații de sincronizare în așteptare.',
        paging,
        async ({ page: n }) =>
          page((await this.orgo.outbox(u)).members, 'id name kind state', n),
      );
      r.write(
        'orgo_reincearca',
        'Reia operația Orgo eligibilă în numele meu.',
        { jobId: uuid },
        async ({ jobId }) => {
          const row = await this.orgo.previewRetry(u, jobId);
          return {
            summary: pick(row, 'id name kind version'),
            execute: () => this.orgo.retry(u, jobId, { version: row.version }),
          };
        },
        true,
      );
    }
    return scope;
  }
}
