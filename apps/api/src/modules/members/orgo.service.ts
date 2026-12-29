import { decodeMemberPhoto } from './member-photo';
import type { OrgoTokenService } from '../auth/orgo-token.service';
import { orgoPlan } from '../membership/orgo-fee-plan';
import { feePriceReference } from './orgo-sync';
import { memberBio } from './orgo-bio';
import { activeTwin } from './orgo-identity';
import { operationContext } from '../audit/operation-context';
import {
  equalValue,
  flattenFields,
  localStatus,
  OrgoRequestError,
  retryDelay,
} from './orgo-sync';
import { createHash, randomUUID } from 'node:crypto';
import {
  cleanProfile,
  branchFor,
  activeRoles,
  object,
  reconcile,
  profileFields,
  readonlyFields,
  projectCustomProfile,
} from './orgo-profile';
import { MembersService } from './members.service';
import { EntityManager } from '@mikro-orm/postgresql';
import { ConfigService } from '@nestjs/config';
import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  Injectable,
  Inject,
  UnauthorizedException,
  Optional,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { CurrentUser } from '../users/users.types';
import { User } from '../users/entities/user.entity';
import { UserRole } from '../users/entities/user-role.enum';
import { OrgoConnection } from '../users/entities/orgo-connection.entity';
import { AuditEntry } from '../audit/entities/audit-entry.entity';
import {
  ScoutMember,
  ScoutUnit,
  ScoutSubunit,
  ScoutUnitSource,
  LocalStructure,
  ScoutAssignment,
  MemberSettings,
  MemberSync,
} from './entities/member.entity';
import { bodyObject, stringValue } from './members.service';
import {
  emptyProfile,
  targetYear,
  branches,
  proposedStructure,
  memberAge,
} from './member.types';

import { importedCategory, categoryLabels, categories } from './organization';
import {
  OrgoObjectJob,
  OrgoObjectLink,
} from './entities/orgo-object-sync.entity';

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
function withoutPatrols(units: Record<string, unknown>[]) {
  const excluded = new Set<number>();
  for (const unit of units) {
    const type = obj(unit.unitType);
    const labels = [type.name, type.namePlural].map((label) =>
      typeof label === 'string'
        ? label
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .trim()
            .toLowerCase()
        : '',
    );
    if (labels.some((label) => /^patrul/.test(label)))
      excluded.add(Number(unit.id));
  }
  // Never retain descendants whose imported parent would be a patrol.
  let previousSize = -1;
  while (previousSize !== excluded.size) {
    previousSize = excluded.size;
    for (const unit of units)
      if (excluded.has(Number(obj(unit.parent).id)))
        excluded.add(Number(unit.id));
  }
  return units.filter((unit) => !excluded.has(Number(unit.id)));
}
const remoteFields = (
  raw: Record<string, unknown>,
): Record<string, unknown> => ({
  name:
    typeof raw.fullName === 'string'
      ? raw.fullName
      : [raw.firstName, raw.lastName]
          .filter((v) => typeof v === 'string')
          .join(' '),
  status: raw.status,
  email: raw.email ?? '',
  phone: raw.phoneNumber ?? '',
  localCenterId: object(raw.localCenter).id ?? null,
  localCenterName: object(raw.localCenter).name ?? null,
  cardId: raw.cardId ?? null,
  type: { id: object(raw.type).id, name: object(raw.type).name },
  userRoles: (Array.isArray(raw.userRoles) ? raw.userRoles : [])
    .map(object)
    .map((r) => ({
      id: r.id,
      roleId: object(r.role).id,
      unitId: object(r.unit).id ?? null,
      dateEnded: r.dateEnded ?? null,
    })),
});

@Injectable()
export class MemberOrgoService {
  private readonly deliveries = new Map<
    string,
    (id: string) => Promise<void>
  >();
  private readonly pumps = new Map<string, () => Promise<void>>();
  registerPump(name: string, pump: () => Promise<void>) {
    this.pumps.set(name, pump);
  }
  registerDelivery(kind: string, handler: (id: string) => Promise<void>) {
    this.deliveries.set(kind, handler);
  }

  async outbox(user: CurrentUser) {
    if (!(await this.members!.admissionScope(user)).admin)
      throw new ForbiddenException();
    const em = this.em.fork();
    const jobs = await em.find(
      MemberSync,
      { state: { $nin: ['synced', 'superseded', 'local-only'] } },
      { orderBy: { createdAt: 'desc' }, limit: 200 },
    );
    const objects = await em.find(
      OrgoObjectJob,
      {},
      { orderBy: { createdAt: 'desc' }, limit: 200 },
    );
    const members = await em.find(ScoutMember, {
      id: { $in: jobs.map((j) => j.memberId) },
    });
    return {
      members: jobs.map((j) => ({
        id: j.id,
        kind: j.kind,
        state: j.state,
        message: j.message,
        name: members.find((m) => m.id === j.memberId)?.name ?? '',
        createdAt: j.createdAt,
      })),
      objects: objects.map((j) => ({
        id: j.id,
        kind: j.subject,
        subjectId: j.subjectId,
        state: j.state,
        message: j.message,
        createdAt: j.createdAt,
      })),
    };
  }

  async previewRetry(user: CurrentUser, id: string) {
    if (!(await this.members!.admissionScope(user)).admin)
      throw new ForbiddenException();
    const em = this.em.fork(),
      job = await em.findOneOrFail(MemberSync, { id }),
      m = await em.findOneOrFail(ScoutMember, { id: job.memberId });
    if (
      !m.orgoId ||
      ![
        'roles',
        'assignment',
        'progression',
        'orgo-profile',
        'profile',
        'grade',
        'bio',
        'status',
        'fee-plan',
        'photo',
      ].includes(job.kind)
    )
      throw new BadRequestException(
        'Operațiunea necesită rezolvare în fișa membrului.',
      );
    const raw = await this.request('/api/v1/users/' + m.orgoId);
    if (Number(object(raw.localCenter).id) !== this.settings().center)
      throw new ForbiddenException();
    const intent = this.intentions(job, m, raw.bio ?? null);
    const observed = {
      ...flattenFields(cleanProfile(raw)),
      status: raw.status,
    } as Record<string, unknown>;
    const labels: Record<string, string> = {
      firstName: 'Prenume',
      lastName: 'Nume',
      middleName: 'Al doilea prenume',
      dateBirth: 'Data nașterii',
      email: 'Email',
      phoneNumber: 'Telefon',
      status: 'Status',
      feeTenantProductPrice: 'Plan cotizație',
      logo: 'Fotografie',
      bio: 'Despre membru',
    };
    const display = (value: unknown): string => {
      if (value == null || value === '') return 'Necompletat';
      if (
        typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean'
      )
        return String(value);
      const row = object(value);
      return typeof row.name === 'string'
        ? row.name
        : typeof row['@id'] === 'string'
          ? row['@id']
          : 'Valoare structurată';
    };
    const changes = Object.entries(intent.expected).map(([key, value]) => ({
      label:
        labels[key] ??
        (key.startsWith('custom:') ? 'Câmp personalizat ' + key.slice(7) : key),
      local: display(value),
      remote: display(observed[key]),
    }));
    if (['roles', 'assignment', 'progression'].includes(job.kind)) {
      const assignments = await em.find(ScoutAssignment, {
        memberId: m.id,
        endedAt: null,
      });
      const units = await em.find(ScoutUnit, {});
      const roleNames: Record<string, string> = {
        leader: 'Lider',
        chief: 'Șef unitate',
        helper: 'Ajutor',
        beneficiary: 'Beneficiar',
        council: 'Consiliu',
        scouter: 'Scouter',
      };
      changes.push({
        label: 'Responsabilități locale active',
        local:
          assignments
            .map(
              (a) =>
                (roleNames[a.role] ?? a.role) +
                (a.unitId
                  ? ' · ' +
                    (units.find((u) => u.id === a.unitId)?.name ?? 'Unitate')
                  : ''),
            )
            .join('; ') || 'Fără responsabilități',
        remote:
          this.rolePreview(raw)
            .map(
              (r) =>
                String(r.name) +
                (typeof r.unitName === 'string' ? ' · ' + r.unitName : ''),
            )
            .join('; ') || 'Fără roluri active',
      });
    }
    const snapshot = {
      id,
      revision: m.revision,
      payload: job.payload,
      baseline: job.baseline,
      remote: cleanProfile(raw),
      roles: this.rolePreview(raw),
      status: raw.status,
    };
    return {
      id,
      name: m.name,
      kind: job.kind,
      version: createHash('sha256')
        .update(JSON.stringify(snapshot))
        .digest('hex'),
      remoteRoles: this.rolePreview(raw),
      remoteStatus: raw.status,
      changes,
      intended: job.payload,
      roleCreateStarted: job.payload.roleCreateStarted === true,
      message:
        'Se va reevalua intenția față de datele curente. Schimbările concurente Orgo se păstrează.',
    };
  }

  async retryObject(user: CurrentUser, id: string, input: unknown) {
    if (!(await this.members!.admissionScope(user)).admin)
      throw new ForbiddenException();
    const b = bodyObject(input);
    return this.em.fork().transactional(async (tx) => {
      await tx.execute('select pg_advisory_xact_lock(2112026)');
      const job = await tx.findOneOrFail(
        OrgoObjectJob,
        { id },
        { refresh: true },
      );
      if (job.state === 'running' || job.state === 'synced')
        throw new ConflictException('Operațiunea este în curs sau confirmată.');
      const link = await tx.findOne(OrgoObjectLink, {
        id: job.subject + ':' + job.subjectId,
      });
      if (b.remoteId) {
        const remoteId = stringValue(b.remoteId, 100);
        if (!/^[a-z0-9-]+$/i.test(remoteId) || !link)
          throw new BadRequestException('Asociere invalidă.');
        link.remoteId = remoteId;
      } else if (b.absenceVerified === true && link && !link.remoteId) {
        const evidence = stringValue(b.evidence, 2000);
        if (evidence.length < 20)
          throw new BadRequestException(
            'Descrie verificarea absenței obiectului din Orgo.',
          );
        link.creationStarted = false;
      } else if (job.state === 'uncertain')
        throw new BadRequestException(
          'Asociază ID-ul existent sau confirmă verificarea absenței.',
        );
      job.state = 'pending';
      job.nextAttemptAt = null;
      tx.create(AuditEntry, {
        actorId: user.id,
        action: 'orgo.object-retry',
        entityType: job.subject,
        entityId: job.subjectId,
        metadata: {
          remoteId: b.remoteId ?? null,
          absenceVerified: b.absenceVerified === true,
          evidence: b.evidence ?? null,
        },
      });
      return { ok: true };
    });
  }
  constructor(
    private readonly em: EntityManager,
    private readonly config: ConfigService,
    @Optional() private readonly members?: MembersService,
    @Optional()
    @Inject('ORGO_MEMBER_TOKENS')
    private readonly tokens?: OrgoTokenService,
  ) {}
  private definitions: Record<string, unknown>[] = [];
  private cached?: { at: number; rows: Record<string, unknown>[] };
  private readonly lookups = new Map<string, Promise<ScoutMember | null>>();

  private async requireLocalAccessAdmin(
    user: CurrentUser,
    tx = this.em.fork(),
  ) {
    const account = await tx.findOne(User, { id: user.id }, { refresh: true });
    if (
      !account ||
      account.memberAccessDisabled ||
      !account.roles.includes(UserRole.SuperAdmin)
    )
      throw new ForbiddenException(
        'Doar superadministratorii pot gestiona accesul local.',
      );
  }

  async localAccessList(user: CurrentUser) {
    await this.requireLocalAccessAdmin(user);
    const rows = await this.em.fork().find(
      ScoutMember,
      {
        localAccessGrantedAt: { $ne: null },
      },
      { orderBy: { name: 'asc' } },
    );
    return rows.map((m) => ({
      id: m.id,
      orgoId: m.orgoId,
      cardId: m.remote?.cardId ?? null,
      name: m.name,
      localCenterName: m.remote?.localCenterName ?? null,
      category: m.category,
      enabled: m.localAccessEnabled,
      status: m.status,
      reason: m.localAccessReason,
      grantedAt: m.localAccessGrantedAt,
      grantedBy: m.localAccessGrantedBy,
      hasAccount: !!m.accountId,
    }));
  }

  private localAccessIdentity(raw: Record<string, unknown>) {
    const name = stringValue(remoteFields(raw).name);
    const center = object(raw.localCenter);
    const birthDate =
      typeof raw.dateBirth === 'string' ? raw.dateBirth.slice(0, 10) : '';
    if (
      !name ||
      !Number.isSafeInteger(Number(center.id)) ||
      Number(center.id) <= 0
    )
      throw new BadGatewayException(
        'Identitatea sau centrul din Membri Scout nu poate fi verificat.',
      );
    if (Number(center.id) === this.settings().center)
      throw new BadRequestException(
        'Persoana aparține deja centrului Cluj. Folosește administrarea membrilor.',
      );
    if (
      raw.status !== (this.config.get<string>('ORGO_ACTIVE_STATUS') ?? 'ACTIVE')
    )
      throw new BadRequestException(
        'Accesul local poate fi acordat numai unui membru activ în Membri Scout.',
      );
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(birthDate) ||
      (memberAge(birthDate) ?? 0) < 18
    )
      throw new BadRequestException(
        'Accesul local necesită o dată a nașterii verificată și vârsta de cel puțin 18 ani.',
      );
    const category = importedCategory(raw);
    const identity = {
      orgoId: Number(raw.id),
      cardId: typeof raw.cardId === 'string' ? raw.cardId : null,
      name,
      localCenterId: Number(center.id),
      localCenterName:
        typeof center.name === 'string'
          ? center.name
          : 'Centru ' + Number(center.id),
      birthDate,
      status: raw.status,
      category:
        category && ['lideri', 'voluntari', 'scouteri'].includes(category)
          ? category
          : 'voluntari',
    };
    return {
      ...identity,
      version: createHash('sha256')
        .update(JSON.stringify(identity))
        .digest('hex'),
    };
  }

  async previewLocalAccess(user: CurrentUser, input: unknown) {
    await this.requireLocalAccessAdmin(user);
    const b = bodyObject(input);
    const raw = await this.readIdentity(stringValue(b.identifier, 40));
    if (!raw)
      throw new BadRequestException(
        'Persoana nu a fost găsită în Membri Scout.',
      );
    return this.localAccessIdentity(raw);
  }

  async grantLocalAccess(user: CurrentUser, input: unknown) {
    await this.requireLocalAccessAdmin(user);
    const b = bodyObject(input);
    const reason = stringValue(b.reason, 1000);
    if (reason.length < 3)
      throw new BadRequestException('Completează motivul accesului local.');
    const raw = await this.readIdentity(stringValue(b.identifier, 40));
    if (!raw)
      throw new BadRequestException(
        'Persoana nu a fost găsită în Membri Scout.',
      );
    const preview = this.localAccessIdentity(raw);
    if (b.version !== preview.version)
      throw new ConflictException(
        'Datele persoanei s-au schimbat. Verifică din nou identitatea.',
      );
    const category = stringValue(b.category);
    if (!['lideri', 'scouteri', 'voluntari'].includes(category))
      throw new BadRequestException('Alege încadrarea locală de adult.');
    return this.em.fork().transactional(async (tx) => {
      await tx.execute('select pg_advisory_xact_lock(9212026)');
      await tx.execute('select pg_advisory_xact_lock(19102026)');
      await this.requireLocalAccessAdmin(user, tx);
      let m = await tx.findOne(ScoutMember, { orgoId: preview.orgoId });
      if (m?.supersededById)
        throw new ConflictException('Fișa a fost înlocuită.');
      if (m?.localAccessEnabled)
        throw new ConflictException('Persoana are deja acces local aprobat.');
      if (!m) {
        m = tx.create(ScoutMember, {
          orgoId: preview.orgoId,
          name: preview.name,
          status: 'review',
          profile: emptyProfile(),
          remote: {},
          lastProgressionYear: targetYear(new Date()),
        });
        await tx.flush();
      }
      m.localAccessEnabled = true;
      m.localAccessGrantedAt = new Date();
      m.localAccessGrantedBy = user.id;
      m.localAccessReason = reason;
      m.structureId = 'cluj';
      m.structureConfirmed = true;
      m.category = category as 'lideri' | 'scouteri' | 'voluntari';
      m.categoryReview = false;
      m.branch = null;
      m.groupId = null;
      const unit = await tx.findOne(ScoutUnit, {
        fixed: true,
        archived: false,
        structureId: 'cluj',
        branch: m.category,
      });
      m.unitId = unit?.id ?? null;
      m.adultKind = category === 'scouteri' ? 'scouter' : 'volunteer';
      await this.reconcileMember(tx, m, raw);
      // Approval grants membership access, never a global role or an imported mandate.
      if (m.accountId) {
        const account = await tx.findOneOrFail(User, { id: m.accountId });
        account.memberAccessDisabled = false;
        account.roles = [];
        account.councilAdmin = false;
      }
      tx.create(AuditEntry, {
        actorId: user.id,
        action: 'members.local-access-granted',
        entityType: 'Member',
        entityId: m.id,
        metadata: {
          orgoId: m.orgoId,
          localCenterId: preview.localCenterId,
          category,
          reason,
        },
      });
      return { id: m.id };
    });
  }

  async revokeLocalAccess(user: CurrentUser, id: string) {
    return this.em.fork().transactional(async (tx) => {
      await tx.execute('select pg_advisory_xact_lock(9212026)');
      await tx.execute('select pg_advisory_xact_lock(19102026)');
      await this.requireLocalAccessAdmin(user, tx);
      const m = await tx.findOneOrFail(ScoutMember, { id }, { refresh: true });
      if (!m.localAccessEnabled)
        throw new ConflictException('Accesul local este deja retras.');
      m.localAccessEnabled = false;
      await this.members!.applyOrgoStatus(tx, m, 'review');
      m.revision++;
      m.updatedAt = new Date();
      tx.create(AuditEntry, {
        actorId: user.id,
        action: 'members.local-access-revoked',
        entityType: 'Member',
        entityId: m.id,
        metadata: { orgoId: m.orgoId },
      });
      return { ok: true };
    });
  }

  /** Resolve only exact identifiers. Errors are deliberately distinct from absence. */
  async verifyIdentity(identifier: string): Promise<ScoutMember | null> {
    const key = identifier.trim();
    if (!/^(?:[1-9]\d{0,9}|[a-zA-Z0-9-]{3,40})$/.test(key))
      throw new BadRequestException('Identificator Orgo invalid.');
    const existing = this.lookups.get(key);
    if (existing) return existing;
    if (this.lookups.size >= 8)
      throw new ServiceUnavailableException(
        'Verificările Orgo sunt ocupate. Reîncearcă.',
      );
    const pending = this.lookupIdentity(key).finally(() =>
      this.lookups.delete(key),
    );
    this.lookups.set(key, pending);
    return pending;
  }

  private async readIdentity(
    key: string,
  ): Promise<Record<string, unknown> | null> {
    if (!/^(?:[1-9]\d{0,9}|[a-zA-Z0-9-]{3,40})$/.test(key))
      throw new BadRequestException('Identificator Membri Scout invalid.');
    let raw: Record<string, unknown>;
    try {
      if (/^[1-9]\d*$/.test(key))
        raw = await this.request('/api/v1/users/' + key);
      else {
        const rows = await this.collection(
          '/api/v1/users?cardId=' + encodeURIComponent(key),
        );
        const matches = rows.filter(
          (r) => String(r.cardId).toUpperCase() === key.toUpperCase(),
        );
        if (!matches.length) return null;
        if (matches.length !== 1)
          throw new ConflictException('Identificator Orgo ambiguu.');
        raw = await this.request('/api/v1/users/' + Number(matches[0].id));
      }
    } catch (error) {
      if (error instanceof OrgoRequestError && error.status === 404)
        return null;
      if (error instanceof ConflictException) throw error;
      throw new ServiceUnavailableException(
        'Verificarea în Orgo nu este disponibilă. Reîncearcă.',
      );
    }
    const orgoId = Number(raw.id);
    if (
      !Number.isSafeInteger(orgoId) ||
      orgoId <= 0 ||
      (/^[1-9]\d*$/.test(key) && orgoId !== Number(key))
    )
      throw new BadGatewayException('Identitate Orgo invalidă.');
    if (
      !/^[1-9]\d*$/.test(key) &&
      String(raw.cardId).toUpperCase() !== key.toUpperCase()
    )
      throw new BadGatewayException('Identitate Orgo invalidă.');
    return raw;
  }

  private async lookupIdentity(key: string): Promise<ScoutMember | null> {
    const raw = await this.readIdentity(key);
    if (!raw) {
      if (/^[1-9]\d*$/.test(key))
        await this.em.fork().transactional(async (tx) => {
          await tx.execute('select pg_advisory_xact_lock(9212026)');
          await tx.execute('select pg_advisory_xact_lock(19102026)');
          const member = await tx.findOne(ScoutMember, {
            orgoId: Number(key),
            localAccessEnabled: true,
          });
          if (member)
            await this.members!.applyOrgoStatus(tx, member, 'inactive');
        });
      return null;
    }
    const orgoId = Number(raw.id);
    return this.em.fork().transactional(async (tx) => {
      await tx.execute('select pg_advisory_xact_lock(9212026)');
      await tx.execute('select pg_advisory_xact_lock(19102026)');
      let member = await tx.findOne(ScoutMember, { orgoId });
      if (member?.supersededById) return null;
      if (
        Number(object(raw.localCenter).id) !== this.settings().center &&
        !member?.localAccessEnabled
      ) {
        if (member) {
          member.remote = { ...member.remote, ...remoteFields(raw) };
          await this.members!.applyOrgoStatus(tx, member, 'review');
          tx.create(AuditEntry, {
            actorId: null,
            action: 'members.orgo-affiliation-changed',
            entityType: 'Member',
            entityId: member.id,
            metadata: { orgoId },
          });
        }
        return null;
      }
      if (!member) {
        const rawName = remoteFields(raw).name;
        const name = typeof rawName === 'string' ? rawName.trim() : '';
        if (!name) throw new BadGatewayException('Membru Orgo fără nume.');
        const connection = await tx.findOne(
          OrgoConnection,
          { orgoUserId: orgoId },
          { populate: ['user'] },
        );
        member = tx.create(ScoutMember, {
          orgoId,
          name,
          accountId: connection?.user.id ?? null,
          structureId: proposedStructure(name),
          structureConfirmed: false,
          category: importedCategory(raw),
          categoryReview: !importedCategory(raw),
          profile: emptyProfile(),
          remote: {},
          status: 'review',
          lastProgressionYear: targetYear(new Date()),
        });
        if (member.category) {
          const unit = await tx.findOne(ScoutUnit, {
            fixed: true,
            archived: false,
            structureId: member.structureId,
            branch: member.category,
          });
          if (unit) {
            member.unitId = unit.id;
            member.branch = branches.includes(
              member.category as (typeof branches)[number],
            )
              ? member.category
              : null;
          }
        }
        await tx.flush();
      }
      await this.reconcileMember(tx, member, raw);
      return member;
    });
  }

  async bootstrap(user: CurrentUser) {
    const account = await this.em.fork().findOne(User, { id: user.id });
    if (!account) throw new ForbiddenException();
    if (user.orgoConnection?.orgoUserId) {
      const member = await this.em
        .fork()
        .findOne(ScoutMember, { orgoId: user.orgoConnection.orgoUserId });
      if (
        !member ||
        account.memberAccessDisabled ||
        Number(member.remote?.localCenterId) !== this.settings().center
      )
        await this.verifyIdentity(String(user.orgoConnection.orgoUserId));
      else if (!member.accountId)
        await this.em
          .fork()
          .nativeUpdate(
            ScoutMember,
            { id: member.id, accountId: null },
            { accountId: user.id },
          );
    }
    const token = await this.claimRefresh();
    if (token) void this.performRefresh(token).catch(() => undefined);
    return this.bootstrapStatus();
  }

  async bootstrapStatus() {
    const row = await this.em.fork().findOne(MemberSettings, { id: 'default' });
    const expired =
      row?.refreshState === 'running' &&
      (!row.refreshClaimedAt ||
        Date.now() - row.refreshClaimedAt.getTime() > 120000);
    return {
      state: expired ? 'failed' : (row?.refreshState ?? 'idle'),
      message: expired
        ? 'Actualizarea a fost întreruptă. Reîncearcă.'
        : (row?.refreshMessage ?? null),
      lastSucceededAt: row?.lastOrgoRefresh ?? null,
      retryAt: row?.refreshRetryAt ?? null,
    };
  }
  private async detailedRoster(fresh = false) {
    if (!fresh && this.cached && Date.now() - this.cached.at < 120000)
      return this.cached.rows;
    const tenants = await this.request(
      '/api/v1/tenants?appHost=' +
        encodeURIComponent(new URL(this.settings().base).hostname),
    );
    const tenantRows = tenants['hydra:member'];
    if (Array.isArray(tenantRows) && tenantRows.length === 1)
      this.definitions = (
        Array.isArray(object(tenantRows[0]).customFields)
          ? (object(tenantRows[0]).customFields as unknown[])
          : []
      )
        .map(object)
        .map((d) => ({
          id: d.id,
          name: d.name ?? d.label,
          type: d.fieldType,
          visibility: d.visibility,
          options: d.fieldOptions,
          isOnlyAdmin: d.isOnlyAdmin === true,
          isEncrypted: d.isEncrypted === true,
        }));
    const roster = await this.roster(),
      rows: Record<string, unknown>[] = [];
    let index = 0;
    await Promise.all(
      Array.from({ length: 6 }, async () => {
        while (index < roster.length) {
          const row = roster[index++];
          const detail = await this.request('/api/v1/users/' + Number(row.id));
          if (
            Number(detail.id) !== Number(row.id) ||
            Number(object(detail.localCenter).id) !== this.settings().center
          )
            throw new BadGatewayException('Fișă Orgo din alt centru.');
          rows.push(detail);
        }
      }),
    );
    rows.sort((a, b) => Number(a.id) - Number(b.id));
    this.cached = { at: Date.now(), rows };
    return rows;
  }
  private projectProfile(m: ScoutMember) {
    const p = m.orgoProfile ?? {};
    if (typeof p.fullName === 'string' && p.fullName.trim())
      m.name = p.fullName;
    else if (typeof p.firstName === 'string' && typeof p.lastName === 'string')
      m.name = [p.firstName, p.middleName, p.lastName]
        .filter(Boolean)
        .join(' ');
    if (
      typeof p.dateBirth === 'string' &&
      /^\d{4}-\d{2}-\d{2}/.test(p.dateBirth)
    )
      m.birthDate = p.dateBirth.slice(0, 10);
    if (p.dateBirth === null) m.birthDate = null;
    m.profile = projectCustomProfile(
      {
        ...m.profile,
        ...(typeof p.email === 'string' ? { email: p.email } : {}),
        ...(typeof p.phoneNumber === 'string' ? { phone: p.phoneNumber } : {}),
      },
      p,
    );
  }
  private rolePreview(raw: Record<string, unknown>) {
    return activeRoles(raw)
      .filter(
        (r) =>
          ![2, 18, 19, 22].includes(Number(object(r.role).id)) &&
          Number(object(object(r.role).unitType).id) !== 4,
      )
      .map((r) => ({
        id: Number(object(r.role).id),
        name: object(r.role).name,
        unitId: Number(object(r.unit).id) || null,
        unitName: object(r.unit).name ?? null,
      }));
  }
  private version(rows: Record<string, unknown>[]) {
    return createHash('sha256')
      .update(
        JSON.stringify(
          rows.map((r) => ({
            id: r.id,
            status: r.status,
            profile: cleanProfile(r),
            roles: this.rolePreview(r),
          })),
        ),
      )
      .digest('hex');
  }
  private async projectCategory(
    tx: EntityManager,
    m: ScoutMember,
    r: Record<string, unknown>,
  ) {
    const incomingCategory = importedCategory(r);
    if (m.category && incomingCategory && m.category !== incomingCategory) {
      m.categoryReview = true;
      m.orgoProfile = {
        ...m.orgoProfile,
        type: {
          id: 38 + categories.indexOf(m.category),
          name: categoryLabels[m.category],
        },
      };
      m.orgoConflicts = {
        ...m.orgoConflicts,
        type: {
          local: {
            id: 38 + categories.indexOf(m.category),
            name: categoryLabels[m.category],
          },
          remote: cleanProfile(r).type,
        },
      };
    } else if (!m.category && incomingCategory && !m.categoryReview) {
      m.category = incomingCategory;
    }
    if (!incomingCategory) m.categoryReview = true;
    const fixedUnit = m.category
      ? await tx.findOne(ScoutUnit, {
          fixed: true,
          structureId: m.structureId,
          branch: m.category,
        })
      : null;
    if (fixedUnit && m.unitId !== fixedUnit.id) {
      m.unitId = fixedUnit.id;
      m.groupId = null;
    }
  }
  private async applyImportedRoles(
    tx: EntityManager,
    m: ScoutMember,
    r: Record<string, unknown>,
    actorId: number,
  ) {
    await this.projectCategory(tx, m, r);
    const incomingBranch = branchFor(r);
    if (m.branch && incomingBranch && m.branch !== incomingBranch) {
      const ids: Record<string, number> = {
        lupisori: 38,
        temerari: 39,
        exploratori: 40,
        seniori: 41,
      };
      const local = { id: ids[m.branch], name: m.branch };
      m.orgoProfile = { ...m.orgoProfile, type: local };
      m.orgoConflicts = {
        ...m.orgoConflicts,
        type: { local, remote: cleanProfile(r).type },
      };
      return;
    }
    if (!m.branch) m.branch = incomingBranch;
    if (Number(object(r.type).id) === 42) m.promiseSource = 'orgo-leader';
    if (Number(object(r.type).id) === 44) m.adultKind = 'scouter';
    else if (!m.branch) m.adultKind = 'volunteer';
    if (m.status !== 'active') return;
    const adult =
      !!m.birthDate &&
      m.birthDate <=
        new Date(new Date().setUTCFullYear(new Date().getUTCFullYear() - 18))
          .toISOString()
          .slice(0, 10);
    const units = await tx.find(ScoutUnit, { archived: false, fixed: true });
    const sources = await tx.find(ScoutUnitSource, {});
    const roles = this.rolePreview(r);
    for (const old of await tx.find(ScoutAssignment, {
      memberId: m.id,
      endedAt: null,
      orgoRoleId: { $ne: null },
    })) {
      const oldUnit = units.find((u) => u.id === old.unitId);
      if (
        !roles.some(
          (role) =>
            role.id === old.orgoRoleId &&
            (old.unitId
              ? sources.some(
                  (s) => s.id === role.unitId && s.unitId === oldUnit?.id,
                )
              : !role.unitId || role.unitId === this.settings().center),
        )
      )
        old.endedAt = new Date();
    }
    await tx.flush();
    if (m.branch && !m.unitId) {
      const candidates = units.filter(
        (u) =>
          u.branch === m.branch &&
          (u.structureId ?? 'cluj') === (m.structureId ?? 'cluj') &&
          roles.some((a) => a.unitId === u.orgoId),
      );
      if (candidates.length === 1) {
        m.unitId = candidates[0].id;
        m.groupId = null;
        tx.create(ScoutAssignment, {
          memberId: m.id,
          unitId: m.unitId,
          groupId: null,
          role: 'beneficiary',
          actorId,
        });
      }
    }
    for (const role of roles) {
      const unit = units.find((u) =>
        sources.some((s) => s.id === role.unitId && s.unitId === u.id),
      );
      const mapped =
        role.id === 8 || role.id === 3
          ? 'council'
          : role.id === 7
            ? 'chief'
            : role.id === 1
              ? 'leader'
              : role.id === 6
                ? 'helper'
                : null;
      if (!mapped || !adult || (mapped !== 'council' && !unit)) continue;
      if (mapped === 'council' && m.structureId !== 'cluj') continue;
      if (unit && unit.structureId !== m.structureId) continue;
      // Imported leader/helper roles without a verified subunit do not grant unit-wide rights.
      if (
        ['chief', 'leader'].includes(mapped) &&
        ((!m.promiseDate && m.promiseSource !== 'orgo-leader') ||
          m.branch === 'seniori')
      )
        continue;
      if (
        mapped === 'council' &&
        role.unitId &&
        role.unitId !== this.settings().center
      )
        continue;
      if (
        mapped === 'chief' &&
        (await tx.findOne(ScoutAssignment, {
          unitId: unit!.id,
          role: 'chief',
          endedAt: null,
          memberId: { $ne: m.id },
        }))
      )
        continue;
      const unitId = mapped === 'council' ? null : unit!.id;
      if (
        !(await tx.findOne(ScoutAssignment, {
          memberId: m.id,
          unitId,
          role: mapped,
        }))
      )
        tx.create(ScoutAssignment, {
          memberId: m.id,
          unitId,
          groupId: null,
          role: mapped,
          orgoRoleId: role.id,
          actorId,
        });
      if (mapped === 'council' && m.accountId) {
        const account = await tx.findOne(User, { id: m.accountId });
        if (account && !account.memberAccessDisabled)
          account.councilAdmin = true;
      }
    }
    if (m.accountId) {
      await tx.flush();
      const account = await tx.findOne(User, { id: m.accountId });
      if (account)
        account.councilAdmin =
          !account.memberAccessDisabled &&
          !!(await tx.findOne(ScoutAssignment, {
            memberId: m.id,
            role: 'council',
            endedAt: null,
          }));
    }
  }
  async refresh(user: CurrentUser) {
    await this.members!.requireRosterAccess(user);
    const token = await this.claimRefresh();
    if (token) void this.performRefresh(token).catch(() => undefined);
    return this.refreshStatus(user);
  }
  async refreshStatus(user: CurrentUser) {
    await this.members!.requireRosterAccess(user);
    const settings = await this.em
      .fork()
      .findOne(MemberSettings, { id: 'default' });
    const expired =
      settings?.refreshState === 'running' &&
      (!settings.refreshClaimedAt ||
        Date.now() - settings.refreshClaimedAt.getTime() > 120000);
    return {
      state: expired ? 'failed' : (settings?.refreshState ?? 'idle'),
      message: expired
        ? 'Actualizarea a fost întreruptă. Reîncearcă.'
        : (settings?.refreshMessage ?? null),
      lastSucceededAt: settings?.lastOrgoRefresh ?? null,
    };
  }
  private async claimRefresh() {
    return this.em.fork().transactional(async (tx) => {
      await tx.execute('select pg_advisory_xact_lock(19102026)');
      const settings =
        (await tx.findOne(MemberSettings, { id: 'default' })) ??
        tx.create(MemberSettings, { id: 'default' });
      if (
        (settings.refreshRetryAt && settings.refreshRetryAt > new Date()) ||
        (settings.refreshState === 'running' &&
          settings.refreshClaimedAt &&
          Date.now() - settings.refreshClaimedAt.getTime() < 120000)
      )
        return null;
      settings.refreshToken = randomUUID();
      settings.refreshClaimedAt = new Date();
      settings.refreshState = 'running';
      settings.refreshMessage = 'Se actualizează din Orgo…';
      return settings.refreshToken;
    });
  }
  private async performRefresh(token: string) {
    const heartbeat = setInterval(() => {
      void this.em
        .fork()
        .nativeUpdate(
          MemberSettings,
          { id: 'default', refreshToken: token, refreshState: 'running' },
          { refreshClaimedAt: new Date() },
        )
        .catch(() => undefined);
    }, 30000);
    heartbeat.unref();
    try {
      // Read and validate every page/detail before applying any roster changes.
      const rows = [...(await this.detailedRoster(true))];
      // Approved adults are absent from Cluj's roster: refresh each exact identity.
      const external = await this.em
        .fork()
        .find(ScoutMember, { localAccessEnabled: true });
      const missing: string[] = [];
      for (const member of external) {
        if (
          !member.orgoId ||
          rows.some((raw) => Number(raw.id) === member.orgoId)
        )
          continue;
        const raw = await this.readIdentity(String(member.orgoId));
        if (raw) rows.push(raw);
        else missing.push(member.id);
      }
      return await this.em.fork().transactional(async (tx) => {
        await tx.execute('select pg_advisory_xact_lock(9212026)');
        await tx.execute('select pg_advisory_xact_lock(19102026)');
        const settings = await tx.findOneOrFail(
          MemberSettings,
          { id: 'default' },
          { refresh: true },
        );
        if (settings.refreshToken !== token) return { updated: 0 };
        for (const id of missing) {
          const member = await tx.findOneOrFail(ScoutMember, { id });
          await this.members!.applyOrgoStatus(tx, member, 'inactive');
        }
        let updated = 0;
        for (const raw of rows) {
          const orgoId = Number(raw.id),
            rawName = remoteFields(raw).name,
            name = typeof rawName === 'string' ? rawName.trim() : '';
          if (!name) throw new BadGatewayException('Membru Orgo fără nume.');
          let m = await tx.findOne(ScoutMember, { orgoId });
          if (m?.supersededById) continue;
          if (!m) {
            // Never merge a provisional identity by a shared name/email.
            if (
              await tx.count(ScoutMember, {
                name: { $ilike: name },
                orgoId: null,
              })
            ) {
              tx.create(AuditEntry, {
                actorId: null,
                action: 'members.orgo-identity-review',
                entityType: 'MemberRegistry',
                entityId: 'orgo',
                metadata: { orgoId },
              });
              continue;
            }
            const connection = await tx.findOne(
              OrgoConnection,
              { orgoUserId: orgoId },
              { populate: ['user'] },
            );
            const category = importedCategory(raw);
            m = tx.create(ScoutMember, {
              orgoId,
              accountId: connection?.user.id ?? null,
              name,
              structureId: proposedStructure(name),
              structureConfirmed: false,
              category,
              categoryReview: !category,
              profile: emptyProfile(),
              birthDate:
                typeof raw.dateBirth === 'string' &&
                /^\d{4}-\d{2}-\d{2}/.test(raw.dateBirth)
                  ? raw.dateBirth.slice(0, 10)
                  : null,
              status: 'review',
              remote: { cardId: raw.cardId ?? null },
              lastProgressionYear: targetYear(new Date()),
            });
            if (
              raw.status ===
                (this.config.get<string>('ORGO_ACTIVE_STATUS') ?? 'ACTIVE') &&
              !(await activeTwin(tx, m))
            )
              m.status = 'active';
            if (category) {
              const unit = await tx.findOne(ScoutUnit, {
                fixed: true,
                structureId: m.structureId,
                branch: category,
              });
              if (unit) {
                m.unitId = unit.id;
                m.branch = category;
              }
            }
            await tx.flush();
          }
          await this.reconcileMember(tx, m, raw);
          updated++;
        }
        settings.lastOrgoRefresh = new Date();
        settings.refreshState = 'succeeded';
        settings.refreshRetryAt = null;
        settings.refreshMessage = null;
        return { updated };
      });
    } catch (error) {
      await this.em.fork().nativeUpdate(
        MemberSettings,
        { id: 'default', refreshToken: token },
        {
          refreshState: 'failed',
          refreshRetryAt: new Date(
            Date.now() +
              Math.max(
                60000,
                error instanceof OrgoRequestError ? error.retryAfterMs : 0,
              ),
          ),
          refreshMessage:
            error instanceof OrgoRequestError &&
            [401, 403].includes(error.status)
              ? 'Accesul Orgo nu permite actualizarea. Contactează administratorul.'
              : 'Actualizarea din Orgo a eșuat. Datele salvate sunt păstrate. Reîncearcă.',
        },
      );
      throw error;
    } finally {
      clearInterval(heartbeat);
    }
  }
  private recordConfirmedBase(m: ScoutMember, values: Record<string, unknown>) {
    for (const [key, value] of Object.entries(values)) {
      if (key === 'status') m.remote = { ...m.remote, status: value };
      else if (key.startsWith('custom:')) {
        const fields = (
          Array.isArray(m.orgoBase?.customFieldValues)
            ? m.orgoBase.customFieldValues
            : []
        ).map((f) => ({ ...object(f) }));
        const id = Number(key.slice(7)),
          field = fields.find((f) => Number(f.field) === id);
        if (field) field.value = value;
        else fields.push({ field: id, value, media: null });
        m.orgoBase = { ...m.orgoBase, customFieldValues: fields };
      } else m.orgoBase = { ...m.orgoBase, [key]: value };
    }
  }
  private async reconcileMember(
    tx: EntityManager,
    m: ScoutMember,
    raw: Record<string, unknown>,
  ) {
    if (!m.accountId) {
      const connection = await tx.findOne(
        OrgoConnection,
        { orgoUserId: m.orgoId },
        { populate: ['user'] },
      );
      if (connection) m.accountId = connection.user.id;
    }
    const before = JSON.stringify({
      profile: m.orgoProfile,
      base: m.orgoBase,
      remote: m.remote,
      status: m.status,
      name: m.name,
      birthDate: m.birthDate,
    });
    let statusAcknowledged = false;
    const observed = {
      ...flattenFields(cleanProfile(raw)),
      status: raw.status,
    } as Record<string, unknown>;
    const inFlight = await tx.find(MemberSync, {
      memberId: m.id,
      state: { $in: ['running', 'uncertain'] },
    });
    for (const operation of inFlight) {
      const intent = this.intentions(operation, m);
      for (const [key, expected] of Object.entries(intent.expected)) {
        if (
          equalValue(observed[key], expected) &&
          !equalValue(intent.local[key], expected)
        ) {
          // Recognize our preceding write before applying Orgo-wins to a newer edit.
          this.recordConfirmedBase(m, { [key]: observed[key] });
          if (key === 'status') statusAcknowledged = true;
        }
      }
    }
    const result = reconcile(
      m.orgoBase ?? {},
      m.orgoProfile ?? {},
      cleanProfile(raw),
    );
    m.orgoProfile = {
      ...result.values,
      customDefinitions: this.definitions.length
        ? this.definitions
        : (m.orgoProfile?.customDefinitions ?? []),
    };
    m.orgoBase = result.base;
    m.orgoConflicts = {};
    this.projectProfile(m);
    m.remote = { ...m.remote, cardId: raw.cardId ?? null };
    const statusJobs = await tx.find(
      MemberSync,
      {
        memberId: m.id,
        kind: 'status',
        state: {
          $in: [
            'pending',
            'running',
            'uncertain',
            'permission-required',
            'unsupported',
            'review',
            'conflict',
          ],
        },
      },
      { orderBy: { createdAt: 'desc' } },
    );
    const pending = statusJobs[0];
    const baseline = pending?.baseline.status ?? m.remote?.status;
    if (
      Number(object(raw.localCenter).id) !== this.settings().center &&
      !m.localAccessEnabled
    ) {
      await this.members!.applyOrgoStatus(tx, m, 'review');
    } else if (
      !statusAcknowledged &&
      (!pending || !equalValue(raw.status, baseline))
    ) {
      await this.members!.applyOrgoStatus(
        tx,
        m,
        localStatus(
          raw.status,
          this.config.get<string>('ORGO_ACTIVE_STATUS') ?? 'ACTIVE',
          this.config.get<string>('ORGO_WITHDRAWN_STATUS'),
        ),
      );
    }
    m.remote = { ...m.remote, ...remoteFields(raw) };
    if (Object.keys(result.conflicts).length)
      tx.create(AuditEntry, {
        actorId: null,
        action: 'members.orgo-superseded',
        entityType: 'Member',
        entityId: m.id,
        metadata: { fields: Object.keys(result.conflicts) },
      });
    if (
      before !==
      JSON.stringify({
        profile: m.orgoProfile,
        base: m.orgoBase,
        remote: m.remote,
        status: m.status,
        name: m.name,
        birthDate: m.birthDate,
      })
    ) {
      m.revision++;
      m.updatedAt = new Date();
    }
  }
  async refreshProfiles() {
    const token = await this.claimRefresh();
    return token ? this.performRefresh(token) : { updated: 0 };
  }
  async daily() {
    const settings = await this.em
      .fork()
      .findOne(MemberSettings, { id: 'default' });
    if (
      !settings?.lastOrgoRefresh ||
      Date.now() - settings.lastOrgoRefresh.getTime() > 86400000
    )
      await this.refreshProfiles();
  }
  async saveProfile(user: CurrentUser, id: string, input: unknown) {
    if (!this.members) throw new ServiceUnavailableException();
    const detail = await this.members.detail(user, id);
    if (!detail.access.edit && !detail.access.own)
      throw new ForbiddenException();
    const b = bodyObject(input),
      values = bodyObject(b.values ?? {});
    return this.em.transactional(async (tx) => {
      await tx.execute('select pg_advisory_xact_lock(19102026)');
      const m = await tx.findOneOrFail(ScoutMember, { id }, { refresh: true });
      const grant = await this.members!.access(tx, user, m);
      if (!grant.edit && !grant.own) throw new ForbiddenException();
      if (m.revision !== Number(b.revision))
        throw new ConflictException('Fișa s-a schimbat. Reîncarcă.');
      const patch: Record<string, unknown> = {};
      const custom: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(values)) {
        if (key.startsWith('custom:')) {
          if (!grant.sensitive)
            throw new ForbiddenException(
              'Informațiile suplimentare necesită acces la fișa protejată.',
            );
          const fieldId = Number(key.slice(7)),
            definitions = Array.isArray(m.orgoProfile?.customDefinitions)
              ? m.orgoProfile.customDefinitions.map(object)
              : [],
            definition = definitions.find((d) => Number(d.id) === fieldId);
          if (
            !definition ||
            ((definition.visibility === 'admin' ||
              definition.isOnlyAdmin === true) &&
              !grant.identity)
          )
            throw new ForbiddenException('Câmp Orgo protejat.');
          const fields = Array.isArray(m.orgoProfile.customFieldValues)
            ? m.orgoProfile.customFieldValues.map(object)
            : [];
          const previous = fields.find(
            (v) => Number(v.field) === fieldId,
          )?.value;
          if (typeof value !== 'string' || value.length > 4000)
            throw new BadRequestException('Valoare invalidă.');
          custom[String(fieldId)] =
            typeof previous === 'boolean'
              ? value === 'true'
              : typeof previous === 'number'
                ? Number(value)
                : value;
          if (
            typeof previous === 'number' &&
            !Number.isFinite(custom[String(fieldId)])
          )
            throw new BadRequestException('Număr invalid.');
          continue;
        }
        if (!(key in profileFields) || readonlyFields.has(key))
          throw new BadRequestException('Câmp nemodificabil.');
        if (
          [
            'firstName',
            'lastName',
            'middleName',
            'dateBirth',
            'dateJoined',
            'dateJoinedFullMember',
          ].includes(key) &&
          !grant.identity
        )
          throw new ForbiddenException();
        if (typeof value !== 'string' || value.length > 4000)
          throw new BadRequestException('Valoare invalidă.');
        patch[key] = value.trim() || null;
      }
      if (Object.keys(custom).length) {
        const fields = Array.isArray(m.orgoProfile.customFieldValues)
          ? m.orgoProfile.customFieldValues.map(object)
          : [];
        for (const [id, value] of Object.entries(custom)) {
          const field = fields.find((f) => Number(f.field) === Number(id));
          if (field) field.value = value;
          else fields.push({ field: Number(id), value, media: null });
        }
        m.orgoProfile = { ...m.orgoProfile, customFieldValues: fields };
        patch.rawUserCustomFieldsValues = Object.fromEntries(
          fields.map((f) => [String(f.field), f.value]),
        );
      }
      m.orgoProfile = {
        ...m.orgoProfile,
        ...Object.fromEntries(
          Object.entries(patch).filter(
            ([key]) => key !== 'rawUserCustomFieldsValues',
          ),
        ),
      };
      if (['firstName', 'lastName', 'middleName'].some((key) => key in patch)) {
        const fullName = [
          m.orgoProfile.firstName,
          m.orgoProfile.middleName,
          m.orgoProfile.lastName,
        ]
          .filter((v) => typeof v === 'string' && v.trim())
          .join(' ');
        if (!fullName)
          throw new BadRequestException('Numele este obligatoriu.');
        m.orgoProfile = { ...m.orgoProfile, fullName };
      }
      this.projectProfile(m);
      m.revision++;
      tx.create(MemberSync, {
        memberId: id,
        revision: m.revision,
        actorId: user.id,
        kind: 'orgo-profile',
        state: m.localAccessEnabled ? 'local-only' : 'pending',
        payload: patch,
        baseline: {
          email: m.remote?.email,
          phoneNumber: m.remote?.phone,
          ...m.orgoBase,
        },
        message: m.localAccessEnabled
          ? 'Date păstrate local; nu sunt trimise în Orgo.'
          : 'În așteptarea sincronizării.',
      });
      tx.create(AuditEntry, {
        actorId: user.id,
        action: 'members.orgo-profile',
        entityType: 'Member',
        entityId: id,
        metadata: { fields: Object.keys(patch) },
      });
      return { ok: true };
    });
  }
  async photo(user: CurrentUser, id: string) {
    if (!this.members) throw new ServiceUnavailableException();
    const detail = await this.members.detail(user, id),
      logo = detail.member.orgoProfile.logo;
    if (typeof logo !== 'string' || !logo)
      throw new BadRequestException('Fotografie indisponibilă.');
    if (logo.startsWith('data:')) return this.decodePhoto(logo);
    const origin = 'https://orgostatic.s3.eu-central-1.amazonaws.com';
    const url = new URL(
      logo.startsWith('https://')
        ? logo
        : '/media/user/' + encodeURIComponent(logo),
      origin,
    );
    if (url.origin !== origin || !url.pathname.startsWith('/media/'))
      throw new BadRequestException('Referință de fotografie invalidă.');
    const response = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok)
      throw new BadGatewayException('Fotografia Orgo nu este disponibilă.');
    const reader = response.body?.getReader();
    if (!reader) throw new BadGatewayException();
    const parts: Buffer[] = [];
    let length = 0;
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.length;
      if (length > 2097152) {
        await reader.cancel();
        throw new BadRequestException('Imagine prea mare.');
      }
      parts.push(Buffer.from(part.value));
    }
    const bytes = Buffer.concat(parts);
    return this.decodePhoto(
      'data:' +
        String(response.headers.get('content-type')).split(';')[0] +
        ';base64,' +
        bytes.toString('base64'),
    );
  }
  private decodePhoto(value: string) {
    return decodeMemberPhoto(value);
  }
  async savePhoto(user: CurrentUser, id: string, input: unknown) {
    if (!this.members) throw new ServiceUnavailableException();
    const detail = await this.members.detail(user, id);
    if (!detail.access.edit && !detail.access.own)
      throw new ForbiddenException();
    const b = bodyObject(input),
      data = stringValue(b.data, 2800000);
    this.decodePhoto(data);
    return this.em.transactional(async (tx) => {
      await tx.execute('select pg_advisory_xact_lock(19102026)');
      const m = await tx.findOneOrFail(ScoutMember, { id }, { refresh: true });
      const grant = await this.members!.access(tx, user, m);
      if (!grant.edit && !grant.own) throw new ForbiddenException();
      if (m.revision !== Number(b.revision))
        throw new ConflictException('Reîncarcă fișa.');
      m.orgoProfile = { ...m.orgoProfile, logo: data };
      m.revision++;
      tx.create(MemberSync, {
        memberId: id,
        revision: m.revision,
        actorId: user.id,
        kind: 'photo',
        state: m.localAccessEnabled ? 'local-only' : 'pending',
        payload: { logo: data },
        baseline: { logo: m.orgoBase?.logo ?? null },
        message: m.localAccessEnabled
          ? 'Fotografie păstrată local; nu este trimisă în Orgo.'
          : 'Fotografie salvată local; sincronizare în așteptare.',
      });
      tx.create(AuditEntry, {
        actorId: user.id,
        action: 'members.photo',
        entityType: 'Member',
        entityId: id,
        metadata: {},
      });
      return { ok: true };
    });
  }
  async resolve(user: CurrentUser, id: string, input: unknown) {
    if (!this.members) throw new ServiceUnavailableException();
    const detail = await this.members.detail(user, id),
      b = bodyObject(input),
      key = stringValue(b.key);
    if (!detail.access.edit && !detail.access.own)
      throw new ForbiddenException();
    return this.em.transactional(async (tx) => {
      await tx.execute('select pg_advisory_xact_lock(19102026)');
      const m = await tx.findOneOrFail(ScoutMember, { id }, { refresh: true });
      const grant = await this.members!.access(tx, user, m);
      if (!grant.edit && !grant.own) throw new ForbiddenException();
      if (m.revision !== Number(b.revision))
        throw new ConflictException('Reîncarcă fișa.');
      const conflict = m.orgoConflicts?.[key];
      if (!conflict) throw new ConflictException('Conflict deja rezolvat.');
      if (!grant.identity)
        throw new ForbiddenException(
          'Rezolvarea diferențelor este rezervată șefului sau consiliului.',
        );
      if (b.choice !== 'remote')
        throw new BadRequestException('Se păstrează valoarea Orgo.');
      m.orgoProfile = { ...m.orgoProfile, [key]: conflict.remote };
      m.orgoBase = { ...m.orgoBase, [key]: conflict.remote };
      const conflicts = { ...m.orgoConflicts };
      delete conflicts[key];
      m.orgoConflicts = conflicts;
      this.projectProfile(m);
      m.revision++;
      tx.create(AuditEntry, {
        actorId: user.id,
        action: 'members.conflict-resolved',
        entityType: 'Member',
        entityId: id,
        metadata: { key, choice: b.choice },
      });
      return { ok: true };
    });
  }
  private async admin(user: CurrentUser, em = this.em) {
    if (!this.members) throw new ServiceUnavailableException();
    await this.members.requireCentral(em, user);
  }
  private settings() {
    const token = this.config.get<string>('ORGO_API_TOKEN')?.trim();
    const center = Number(this.config.get<string>('ORGO_LOCAL_CENTER_ID'));
    const base = this.config.getOrThrow<string>('ORGO_OAUTH_BASE_URL');
    if (!token || !Number.isInteger(center) || center <= 0)
      throw new ServiceUnavailableException(
        'Configurează tokenul server-to-server și ID-ul centrului local Orgo.',
      );
    if (new URL(base).protocol !== 'https:')
      throw new ServiceUnavailableException(
        'Adresa Orgo trebuie să folosească HTTPS.',
      );
    return { token, center, base };
  }
  private async request(path: string, patch?: Record<string, unknown>) {
    return this.serverRequest(path, patch ? 'PATCH' : 'GET', patch);
  }
  async registrationEmailExists(email: string): Promise<boolean> {
    const normalized = email.trim().toLowerCase();
    // The public check-email-exists route rejects new addresses in the live
    // tenant. Use the exact user filter, verified with positive/negative controls.
    const result = await this.request(
      '/api/v1/users?email=' + encodeURIComponent(normalized),
    );
    const rows = result['hydra:member'];
    const total = result['hydra:totalItems'];
    if (
      !Array.isArray(rows) ||
      !Number.isSafeInteger(total) ||
      Number(total) < rows.length ||
      rows.some((value) => {
        const row = object(value);
        return (
          !Number.isSafeInteger(row.id) ||
          Number(row.id) <= 0 ||
          typeof row.email !== 'string' ||
          row.email.trim().toLowerCase() !== normalized
        );
      }) ||
      (rows.length === 0 && total !== 0)
    )
      throw new BadGatewayException(
        'Orgo nu a confirmat verificarea emailului.',
      );
    return rows.length > 0;
  }
  async serverRequest(
    path: string,
    method: 'GET' | 'PATCH' | 'POST' = 'GET',
    patch?: Record<string, unknown>,
  ) {
    const s = this.settings(),
      url = new URL(path, s.base);
    if (
      url.origin !== new URL(s.base).origin ||
      !url.pathname.startsWith('/api/v1/')
    )
      throw new BadGatewayException('Adresă Orgo invalidă.');
    const response = await fetch(url, {
      method,
      headers: {
        'Api-Token': s.token,
        Accept: 'application/ld+json, application/json',
        ...(patch
          ? {
              'Content-Type':
                method === 'PATCH'
                  ? 'application/merge-patch+json'
                  : 'application/json',
            }
          : {}),
      },
      ...(patch ? { body: JSON.stringify(patch) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      const retry = response.headers.get('retry-after');
      const seconds = retry ? Number(retry) : NaN;
      const delay = Number.isFinite(seconds)
        ? seconds * 1000
        : retry
          ? Math.max(0, Date.parse(retry) - Date.now())
          : 0;
      throw new OrgoRequestError(
        response.status,
        Number.isFinite(delay) ? delay : 0,
      );
    }
    return obj(await response.json());
  }
  private async collection(path: string) {
    const rows: Record<string, unknown>[] = [];
    const seen = new Set<string>();
    let next: string | undefined = path;
    let total: number | undefined;
    while (next) {
      const url = new URL(next, this.settings().base),
        initial = new URL(path, this.settings().base);
      if (
        url.origin !== initial.origin ||
        url.pathname !== initial.pathname ||
        url.searchParams.get('localCenter') !==
          initial.searchParams.get('localCenter') ||
        seen.has(url.href) ||
        seen.size >= 1000
      )
        throw new BadGatewayException('Paginare Orgo invalidă.');
      seen.add(url.href);
      const payload = await this.request(url.pathname + url.search);
      const page = payload['hydra:member'];
      if (!Array.isArray(page))
        throw new BadGatewayException('Colecție Orgo invalidă.');
      if (typeof payload['hydra:totalItems'] === 'number') {
        if (total !== undefined && total !== payload['hydra:totalItems'])
          throw new BadGatewayException(
            'Registrul s-a schimbat în timpul citirii.',
          );
        total = payload['hydra:totalItems'];
      }
      rows.push(...page.map(obj));
      const candidate = obj(payload['hydra:view'])['hydra:next'];
      next = typeof candidate === 'string' ? candidate : undefined;
    }
    if (total !== undefined && rows.length !== total)
      throw new BadGatewayException('Registru Orgo incomplet.');
    return rows;
  }
  private async roster() {
    const { center } = this.settings();
    const rows = await this.collection(
      `/api/v1/users?localCenter=${center}&page=1`,
    );
    if (rows.some((r) => Number(obj(r.localCenter).id) !== center))
      throw new BadGatewayException('Orgo a returnat membri din alt centru.');
    if (
      new Set(rows.map((r) => r.id)).size !== rows.length ||
      rows.some((r) => !Number.isInteger(r.id) || Number(r.id) <= 0)
    )
      throw new BadGatewayException('Identități Orgo invalide.');
    return rows;
  }
  async discover(user: CurrentUser) {
    await this.admin(user);
    const { center } = this.settings();
    const members = await this.detailedRoster();
    const units = await this.collection(
      `/api/v1/units?localCenter=${center}&page=1`,
    );
    return {
      version: this.version(members),
      serverToken: true,
      writesEnabled:
        this.config.get<string>('ORGO_MEMBER_WRITES_ENABLED') === 'true',
      inactiveMembers: members
        .filter((r) => r.status === 'INACTIVE')
        .map((r) => ({
          id: r.id,
          name: remoteFields(r).name,
        })),
      members: members
        .filter((r) => r.status !== 'INACTIVE')
        .map((r) => ({
          id: r.id,
          ...remoteFields(r),
          birthDate: r.dateBirth ?? null,
          type: object(r.type).name ?? null,
          roles: this.rolePreview(r),
        })),
      importedUnitIds: (await this.em.find(ScoutUnitSource, {})).map(
        (u) => u.id,
      ),
      units: withoutPatrols(units).map((r) => ({
        id: r.id,
        name: r.name,
        parent: obj(r.parent).id ?? null,
        type: obj(r.unitType).name ?? null,
      })),
      message:
        'Selectează importul numai după verificarea registrului. Clasele și rolurile locale se repartizează explicit; nu sunt ghicite din vârstă sau nume.',
    };
  }
  async import(user: CurrentUser, input: unknown) {
    await this.admin(user);
    const b = bodyObject(input);
    if (b.confirm !== true)
      throw new BadRequestException('Confirmă importul după previzualizare.');
    const rows = await this.detailedRoster();
    if (b.version && b.version !== this.version(rows))
      throw new ConflictException(
        'Registrul Orgo s-a schimbat. Reîncarcă previzualizarea.',
      );
    const selectedUnits = b.units === undefined ? [] : b.units;
    if (!Array.isArray(selectedUnits) || selectedUnits.length > 100)
      throw new BadRequestException('Unități invalide.');
    const remoteUnits = selectedUnits.length
      ? withoutPatrols(
          await this.collection(
            `/api/v1/units?localCenter=${this.settings().center}&page=1`,
          ),
        )
      : [];
    return this.em.transactional(async (tx) => {
      await tx.execute('select pg_advisory_xact_lock(19102026)');
      await this.admin(user, tx);
      let unitsAdded = 0;
      for (const selected of selectedUnits) {
        const row = bodyObject(selected),
          remote = remoteUnits.find((u) => u.id === Number(row.orgoId));
        if (
          !remote ||
          (remote.localCenter &&
            Number(obj(remote.localCenter).id) !== this.settings().center)
        )
          throw new BadRequestException(
            'Unitatea nu poate fi importată din centrul configurat.',
          );
        if (await tx.findOne(ScoutUnitSource, { id: Number(remote.id) }))
          continue;
        const branch = stringValue(row.branch);
        if (!branches.includes(branch as (typeof branches)[number]))
          throw new BadRequestException(
            'Alege ramura fiecărei unități importate.',
          );
        const structureId = stringValue(row.structureId);
        await tx.findOneOrFail(LocalStructure, { id: structureId });
        const parent = await tx.findOneOrFail(ScoutUnit, {
          fixed: true,
          structureId,
          branch: branch as (typeof branches)[number],
        });
        const group = tx.create(ScoutSubunit, {
          name: stringValue(remote.name),
          parentId: parent.id,
          branch: parent.branch,
          structureId,
          orgoId: Number(remote.id),
          structureConfirmed: true,
        });
        await tx.flush();
        tx.create(ScoutUnitSource, {
          id: Number(remote.id),
          unitId: parent.id,
          groupId: group.id,
        });
        unitsAdded++;
      }
      await tx.flush();
      let added = 0,
        conflicts = 0;
      for (const r of rows) {
        const fields = remoteFields(r),
          name = stringValue(fields.name);
        if (!name)
          throw new BadGatewayException('Orgo a returnat un membru fără nume.');
        const connection = await tx.findOne(
          OrgoConnection,
          { orgoUserId: Number(r.id) },
          { populate: ['user'] },
        );
        let member = await tx.findOne(ScoutMember, { orgoId: Number(r.id) });
        if (member?.supersededById) continue;
        const newlyImported = !member;
        if (!member) {
          // Never automatically merge a provisional local identity by name or shared email.
          if (
            await tx.count(ScoutMember, {
              name: { $ilike: name },
              orgoId: null,
            })
          ) {
            conflicts++;
            continue;
          }
          member = tx.create(ScoutMember, {
            orgoId: Number(r.id),
            accountId: connection?.user.id ?? null,
            name,
            structureId: proposedStructure(name),
            category: importedCategory(r),
            categoryReview: !importedCategory(r),
            birthDate:
              typeof r.dateBirth === 'string' &&
              /^\d{4}-\d{2}-\d{2}/.test(r.dateBirth)
                ? r.dateBirth.slice(0, 10)
                : null,
            profile: {
              ...emptyProfile(),
              email: typeof fields.email === 'string' ? fields.email : '',
              phone: typeof fields.phone === 'string' ? fields.phone : '',
            },
            status: localStatus(
              r.status,
              this.config.get<string>('ORGO_ACTIVE_STATUS') ?? 'ACTIVE',
              this.config.get<string>('ORGO_WITHDRAWN_STATUS'),
            ),
            remote: fields,
            lastProgressionYear: targetYear(new Date()),
          });
          if (member.status === 'active' && (await activeTwin(tx, member))) {
            member.status = 'review';
            conflicts++;
          }
          await tx.flush();
          added++;
        } else {
          if (connection && !member.accountId)
            member.accountId = connection.user.id;
          if (JSON.stringify(member.remote) !== JSON.stringify(fields)) {
            const pending = await tx.count(MemberSync, {
              memberId: member.id,
              state: {
                $in: [
                  'pending',
                  'running',
                  'conflict',
                  'unsupported',
                  'uncertain',
                  'permission-required',
                  'review',
                ],
              },
            });
            if (pending) {
              conflicts++;
              continue;
            }
            // Imported snapshots never change local lifecycle or assignments implicitly.
            member.remote = fields;
            member.name = name;
            member.revision++;
          }
        }
        const result = reconcile(
          member.orgoBase ?? {},
          member.orgoProfile ?? {},
          cleanProfile(r),
        );
        member.orgoProfile = {
          ...result.values,
          customDefinitions: this.definitions,
        };
        member.orgoBase = result.base;
        member.orgoConflicts = result.conflicts;
        this.projectProfile(member);
        if (newlyImported && member.status === 'active')
          await this.applyImportedRoles(tx, member, r, user.id);
      }
      tx.create(AuditEntry, {
        actorId: user.id,
        action: 'members.orgo-import',
        entityType: 'MemberRegistry',
        entityId: 'orgo',
        metadata: { added, conflicts },
      });
      return { added, conflicts, unitsAdded };
    });
  }
  async retry(user: CurrentUser, id: string, input: unknown = {}) {
    await this.admin(user);
    const b = bodyObject(input);
    const preview = await this.previewRetry(user, id);
    if (b.version !== preview.version)
      throw new ConflictException(
        'Verifică mai întâi datele curente și confirmă previzualizarea.',
      );
    if (b.keepLocal === true)
      throw new BadRequestException(
        'La diferențe concurente se păstrează valoarea Orgo.',
      );
    return this.em.transactional(async (tx) => {
      await tx.execute('select pg_advisory_xact_lock(19102026)');
      await this.admin(user, tx);
      const operation = await tx.findOneOrFail(MemberSync, { id });
      if (['synced', 'running', 'superseded'].includes(operation.state))
        throw new BadRequestException(
          'Operațiunea este finalizată sau în curs.',
        );
      if (
        b.absenceVerified === true &&
        operation.payload.roleCreateStarted === true
      ) {
        if (stringValue(b.evidence, 2000).length < 20)
          throw new BadRequestException(
            'Descrie verificarea absenței rolului din Orgo.',
          );
        operation.payload = { ...operation.payload, roleCreateStarted: false };
      }
      const previousActorId = operation.actorId;
      const beforeState = operation.state;
      operation.actorId = user.id;
      operation.nextAttemptAt = null;
      operation.attempts = 0;
      operation.state = 'pending';
      operation.completedAt = null;
      const current = await tx.findOneOrFail(ScoutMember, {
        id: operation.memberId,
      });
      operation.revision = current.revision;
      if (operation.kind === 'status')
        operation.payload = { status: current.status };
      if (operation.kind === 'profile' && operation.payload.contact)
        operation.payload = {
          ...operation.payload,
          contact: {
            email: current.profile.email,
            phone: current.profile.phone,
          },
        };
      if (operation.kind === 'orgo-profile')
        operation.payload = Object.fromEntries(
          Object.keys(operation.payload).map((key) => [
            key,
            key === 'rawUserCustomFieldsValues'
              ? Object.fromEntries(
                  (Array.isArray(current.orgoProfile?.customFieldValues)
                    ? current.orgoProfile.customFieldValues
                    : []
                  )
                    .map(object)
                    .map((f) => [String(f.field), f.value]),
                )
              : (current.orgoProfile?.[key] ?? null),
          ]),
        );
      operation.message = 'Verificarea a fost programată.';
      tx.create(AuditEntry, {
        actorId: user.id,
        action: 'members.sync-retry',
        entityType: 'MemberSync',
        entityId: id,
        metadata: {
          ...operationContext.getStore(),
          beforeState,
          afterState: operation.state,
          previousActorId,
          actorId: user.id,
          absenceVerified: b.absenceVerified === true,
          evidence: stringValue(b.evidence, 2000),
        },
      });
      return { ok: true };
    });
  }
  async link(user: CurrentUser, id: string, input: unknown) {
    await this.admin(user);
    const b = bodyObject(input),
      orgoId = Number(b.orgoId);
    if (!Number.isInteger(orgoId) || orgoId <= 0)
      throw new BadRequestException('ID Orgo invalid.');
    const remote = await this.request(`/api/v1/users/${orgoId}`);
    if (
      Number(remote.id) !== orgoId ||
      Number(obj(remote.localCenter).id) !== this.settings().center
    )
      throw new BadRequestException(
        'Identitatea Orgo nu aparține centrului configurat.',
      );
    return this.em.transactional(async (tx) => {
      await tx.execute('select pg_advisory_xact_lock(19102026)');
      await this.admin(user, tx);
      const member = await tx.findOneOrFail(ScoutMember, { id });
      if (member.orgoId && member.orgoId !== orgoId)
        throw new BadRequestException('Membrul are deja o identitate Orgo.');
      const other = await tx.findOne(ScoutMember, { orgoId });
      if (other && other.id !== id)
        throw new BadRequestException(
          'Identitatea este deja asociată altui membru.',
        );
      member.orgoId = orgoId;
      member.remote = remoteFields(remote);
      member.revision++;
      const connection = await tx.findOne(
        OrgoConnection,
        { orgoUserId: orgoId },
        { populate: ['user'] },
      );
      if (connection) member.accountId = connection.user.id;
      tx.create(AuditEntry, {
        actorId: user.id,
        action: 'members.orgo-link',
        entityType: 'Member',
        entityId: id,
        metadata: { orgoId },
      });
      return { ok: true };
    });
  }
  async feePlanContext(orgoId: number) {
    const settings = this.settings();
    const raw = await this.request('/api/v1/users/' + orgoId);
    if (
      Number(raw.id) !== orgoId ||
      Number(object(raw.localCenter).id) !== settings.center
    )
      throw new BadGatewayException('Identitate Orgo invalidă.');
    const choices = await this.registrationFeeChoices();
    const member = await this.em.fork().findOne(ScoutMember, { orgoId });
    return {
      baseline: feePriceReference(raw.feeTenantProductPrice),
      choices,
      memberRevision: member?.revision ?? null,
    };
  }
  private async registrationFeeChoices() {
    const settings = this.settings();
    const tenants = await this.request(
      '/api/v1/tenants?appHost=' +
        encodeURIComponent(new URL(settings.base).hostname),
    );
    const rows = tenants['hydra:member'];
    if (!Array.isArray(rows) || rows.length !== 1)
      throw new BadGatewayException('Catalog Orgo ambiguu.');
    const productId = object(
      object(object(rows[0]).settingFeatures).fees,
    ).productUuid;
    if (typeof productId !== 'string' || !/^[a-zA-Z0-9-]+$/.test(productId))
      throw new BadGatewayException('Catalog Orgo invalid.');
    const product = await this.request('/api/v1/products/' + productId);
    const now = Date.now();
    const choices = (
      Array.isArray(product.productPrices) ? product.productPrices : []
    )
      .map(object)
      .filter(
        (price) =>
          !price.isArchived &&
          !price.isCompanyPrice &&
          !price.isHidden &&
          (!price.validFrom ||
            (typeof price.validFrom === 'string' &&
              Date.parse(price.validFrom) <= now)) &&
          (!price.validTo ||
            (typeof price.validTo === 'string' &&
              Date.parse(price.validTo) >= now)) &&
          (!Array.isArray(price.allowedLocalCenters) ||
            !price.allowedLocalCenters.length ||
            price.allowedLocalCenters.some(
              (center) =>
                Number(object(center).id ?? center) === settings.center,
            )),
      )
      .map((price) => ({
        plan: orgoPlan(price),
        reference: feePriceReference(price),
      }))
      .filter((price) => price.plan && price.reference);
    return choices;
  }
  async registrationFeePrice(plan: string): Promise<string> {
    const choices = (await this.registrationFeeChoices()).filter(
      (price) => price.plan === plan,
    );
    if (choices.length !== 1 || !choices[0].reference)
      throw new BadGatewayException(
        'Catalogul Orgo nu oferă un preț unic pentru cotizația familială.',
      );
    return choices[0].reference;
  }
  async queueFeePlan(
    tx: EntityManager,
    user: CurrentUser,
    orgoId: number,
    plan: string,
    reference: string,
    baseline: string | null,
    revision: number | null,
  ) {
    await tx.execute('select pg_advisory_xact_lock(19102026)');
    const member = await tx.findOne(ScoutMember, { orgoId }, { refresh: true });
    if (!member || member.revision !== revision)
      throw new ConflictException(
        'Reîncarcă registrul de membri și previzualizarea.',
      );
    member.orgoBase = { ...member.orgoBase, feeTenantProductPrice: baseline };
    member.orgoProfile = {
      ...member.orgoProfile,
      feeTenantProductPrice: reference,
    };
    member.revision++;
    member.updatedAt = new Date();
    tx.create(MemberSync, {
      memberId: member.id,
      actorId: user.id,
      revision: member.revision,
      kind: 'fee-plan',
      payload: { plan, feeTenantProductPrice: reference },
      baseline: { feeTenantProductPrice: baseline },
      message: 'Tipul cotizației așteaptă sincronizarea cu Orgo.',
    });
  }
  private processing = false;
  private intentions(
    job: MemberSync,
    m: ScoutMember,
    sourceBio: unknown = m.orgoProfile?.bio,
  ): {
    expected: Record<string, unknown>;
    local: Record<string, unknown>;
    baseline: Record<string, unknown>;
  } {
    const expected: Record<string, unknown> = {},
      baseline = { ...job.baseline };
    const local = flattenFields(m.orgoProfile ?? {});
    if (job.kind === 'status') {
      const code = this.config.get<string>(
        job.payload.status === 'withdrawn'
          ? 'ORGO_WITHDRAWN_STATUS'
          : 'ORGO_ACTIVE_STATUS',
      );
      if (
        code &&
        ['active', 'withdrawn'].includes(String(job.payload.status))
      ) {
        expected.status = code;
        local.status =
          m.status === 'active'
            ? this.config.get<string>('ORGO_ACTIVE_STATUS')
            : m.status === 'withdrawn'
              ? this.config.get<string>('ORGO_WITHDRAWN_STATUS')
              : m.remote?.status;
      }
    } else if (job.kind === 'grade') {
      const field = Number(this.config.get<string>('ORGO_GRADE_FIELD_ID'));
      if (Number.isInteger(field) && field > 0) {
        expected['custom:' + field] = job.payload.grade;
        local['custom:' + field] = m.grade;
      } else {
        expected.bio = memberBio(
          sourceBio,
          Number.isInteger(job.payload.grade)
            ? Number(job.payload.grade)
            : null,
          m.structureId,
          true,
        );
        local.bio = memberBio(sourceBio, m.grade, m.structureId, true);
      }
    } else if (job.kind === 'bio') {
      const field = Number(this.config.get<string>('ORGO_GRADE_FIELD_ID'));
      expected.bio = local.bio = memberBio(
        sourceBio,
        m.grade,
        m.structureId,
        !(Number.isInteger(field) && field > 0),
      );
    } else if (job.kind === 'fee-plan') {
      expected.feeTenantProductPrice = job.payload.feeTenantProductPrice;
    } else if (job.kind === 'photo') expected.logo = job.payload.logo;
    else if (job.kind === 'profile') {
      const contact = object(job.payload.contact);
      for (const [source, key] of [
        ['email', 'email'],
        ['phone', 'phoneNumber'],
      ]) {
        if (source in contact) {
          expected[key] = contact[source];
          baseline[key] = job.baseline[source];
          local[key] = source === 'email' ? m.profile.email : m.profile.phone;
        }
      }
    } else if (job.kind === 'orgo-profile') {
      Object.assign(
        expected,
        Object.fromEntries(
          Object.entries(job.payload).filter(
            ([key]) => key in profileFields && !readonlyFields.has(key),
          ),
        ),
      );
      for (const [id, value] of Object.entries(
        object(job.payload.rawUserCustomFieldsValues),
      )) {
        if (!/^\d+$/.test(id))
          throw new BadRequestException('Câmp personalizat invalid.');
        expected['custom:' + id] = value;
      }
    }
    return {
      expected,
      local,
      baseline: {
        ...flattenFields(baseline),
        ...(job.kind === 'grade' ? {} : flattenFields(m.orgoBase ?? {})),
        ...(job.kind === 'status'
          ? { status: m.remote?.status ?? baseline.status }
          : {}),
        ...(['grade', 'bio'].includes(job.kind) && 'bio' in expected
          ? { bio: sourceBio }
          : {}),
      },
    };
  }
  async run() {
    if (this.processing) return;
    this.processing = true;
    try {
      const em = this.em.fork();
      const states = ['pending', 'running', 'uncertain', 'permission-required'];
      const jobs = await em.find(
        MemberSync,
        {
          state: { $in: states },
          $or: [
            { nextAttemptAt: null },
            { nextAttemptAt: { $lte: new Date() } },
          ],
        },
        { orderBy: { createdAt: 'asc' }, limit: 30 },
      );
      for (const job of jobs) {
        const handler = this.deliveries.get(job.kind);
        if (handler) await handler(job.id);
        else await this.deliver(job.id);
      }
      for (const pump of this.pumps.values()) await pump();
    } finally {
      this.processing = false;
    }
  }
  private async memberTransport(
    path: string,
    init: { method: 'GET' | 'PATCH' | 'POST'; body?: string | FormData },
    claim: MemberSync,
    mode: { delegated: boolean; observed?: Record<string, unknown> },
  ) {
    const delegate = async () => {
      if (!claim.actorId || !this.tokens || !this.members)
        throw new UnauthorizedException(
          'Operațiunea necesită un utilizator cu acces Orgo.',
        );
      const m = await this.em
        .fork()
        .findOneOrFail(ScoutMember, { id: claim.memberId });
      const fields = Object.keys(this.intentions(claim, m).expected);
      await this.members.authorizeSyncActor(
        claim.actorId,
        claim.memberId,
        claim.kind,
        fields,
      );
      const switching = !mode.delegated;
      mode.delegated = true;
      if (switching && init.method !== 'GET') {
        // Re-read under the replacement credential before a rejected server write is retried.
        const check = await this.tokens.memberRequest(
          claim.actorId,
          '/api/v1/users/' + m.orgoId,
          { method: 'GET' },
        );
        if (!check.ok) throw new OrgoRequestError(check.status);
        const raw = object(await check.json());
        if (
          Number(raw.id) !== m.orgoId ||
          Number(object(raw.localCenter).id) !== this.settings().center
        )
          throw new BadGatewayException('Identitate Orgo invalidă.');
        const current = {
          ...flattenFields(cleanProfile(raw)),
          status: raw.status,
        } as Record<string, unknown>;
        if (
          fields.some(
            (field) => !equalValue(current[field], mode.observed?.[field]),
          )
        )
          throw new ConflictException(
            'Datele Orgo s-au schimbat. Se reia verificarea.',
          );
      }
      mode.delegated = true;
      return this.tokens.memberRequest(claim.actorId, path, init);
    };
    let response: Response;
    if (
      mode.delegated ||
      (init.method !== 'GET' &&
        this.config.get<string>('ORGO_MEMBER_WRITES_ENABLED') !== 'true')
    )
      response = await delegate();
    else {
      const settings = this.settings();
      if (init.method !== 'GET' && this.members && claim.actorId)
        await this.members.authorizeSyncActor(
          claim.actorId,
          claim.memberId,
          claim.kind,
          Object.keys(
            this.intentions(
              claim,
              await this.em
                .fork()
                .findOneOrFail(ScoutMember, { id: claim.memberId }),
            ).expected,
          ),
        );
      const url = new URL(path, settings.base);
      if (
        url.origin !== new URL(settings.base).origin ||
        !/^\/api\/v1\/(users\/\d+|media_objects)$/.test(url.pathname)
      )
        throw new BadGatewayException('Adresă Orgo invalidă.');
      response = await fetch(url, {
        method: init.method,
        headers: {
          'Api-Token': settings.token,
          Accept: 'application/ld+json, application/json',
          ...(typeof init.body === 'string'
            ? { 'Content-Type': 'application/merge-patch+json' }
            : {}),
        },
        ...(init.body ? { body: init.body } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(30000),
      });
      if ([401, 403].includes(response.status)) response = await delegate();
    }
    if (!response.ok) {
      const retry = response.headers.get('retry-after'),
        seconds = retry ? Number(retry) : NaN;
      throw new OrgoRequestError(
        response.status,
        Number.isFinite(seconds) ? seconds * 1000 : 0,
      );
    }
    return object(await response.json());
  }
  private async deliver(id: string) {
    const claim = await this.em.fork().transactional(async (tx) => {
      await tx.execute('select pg_advisory_xact_lock(19102026)');
      const operation = await tx.findOneOrFail(
        MemberSync,
        { id },
        { refresh: true },
      );
      if (
        !['pending', 'running', 'uncertain', 'permission-required'].includes(
          operation.state,
        ) ||
        (operation.nextAttemptAt &&
          operation.nextAttemptAt.getTime() > Date.now()) ||
        (operation.state === 'running' &&
          operation.claimedAt &&
          Date.now() - operation.claimedAt.getTime() < 120000)
      )
        return null;
      const concurrent = await tx.execute<{ id: string }[]>(
        "select id from member_sync_operations where member_id = ? and id <> ? and state = 'running' and claimed_at > ? limit 1",
        [operation.memberId, id, new Date(Date.now() - 120000)],
      );
      if (concurrent?.length) return null;
      operation.claimToken = randomUUID();
      operation.state = 'running';
      operation.claimedAt = new Date();
      operation.attempts = (operation.attempts ?? 0) + 1;
      operation.message = 'Se sincronizează cu Orgo.';
      return { ...operation };
    });
    if (!claim) return;
    const heartbeat = setInterval(() => {
      void this.em
        .fork()
        .nativeUpdate(
          MemberSync,
          { id: claim.id, claimToken: claim.claimToken, state: 'running' },
          { claimedAt: new Date() },
        )
        .catch(() => undefined);
    }, 30000);
    heartbeat.unref();
    try {
      await this.deliverClaim(claim);
    } finally {
      clearInterval(heartbeat);
    }
  }
  private async deliverClaim(claim: MemberSync) {
    if (['roles', 'assignment', 'progression'].includes(claim.kind)) {
      await this.deliverOrganization(claim);
      return;
    }
    const em = this.em.fork();
    const member = await em.findOneOrFail(
      ScoutMember,
      { id: claim.memberId },
      { refresh: true },
    );
    const revision = member.revision;
    let state = 'unsupported',
      message = 'Operațiunea nu are o mapare Orgo verificată.';
    let nextAttemptAt: Date | null = null;
    const accepted: Record<string, unknown> = {};
    const superseded: string[] = [];
    const confirmedWrites: Record<string, unknown> = {};
    let attemptedWrite = false;
    const credentialMode: {
      delegated: boolean;
      observed?: Record<string, unknown>;
    } = {
      delegated:
        !!this.tokens &&
        this.config.get<string>('ORGO_MEMBER_WRITES_ENABLED') !== 'true',
    };
    try {
      if (!member.orgoId) {
        state = 'permission-required';
        message = 'Asociază o identitate Orgo înainte de sincronizare.';
      } else {
        const read = async () => {
          const raw = await this.memberTransport(
            '/api/v1/users/' + member.orgoId,
            { method: 'GET' },
            claim,
            credentialMode,
          );
          if (
            Number(raw.id) !== member.orgoId ||
            Number(object(raw.localCenter).id) !== this.settings().center
          )
            throw new BadGatewayException('Identitate Orgo invalidă.');
          return raw;
        };
        const raw = await read();
        const remote: Record<string, unknown> = {
          ...flattenFields(cleanProfile(raw)),
          status: raw.status,
        };
        credentialMode.observed = remote;
        const intent = this.intentions(claim, member, remote.bio ?? null);
        // Merge generated details into the latest remote prose, including edits
        // made directly in Orgo since the last import. Never replay an old bio.
        const patch: Record<string, unknown> = {};
        for (const [key, expected] of Object.entries(intent.expected)) {
          const current = intent.local[key];
          if (!equalValue(current, expected)) {
            // A refresh or a newer local edit superseded this field's old intent.
            superseded.push(key);
          } else if (equalValue(remote[key], expected))
            accepted[key] = remote[key];
          else if (!equalValue(remote[key], intent.baseline[key])) {
            accepted[key] = remote[key];
            superseded.push(key);
          } else patch[key] = expected;
        }
        if (!Object.keys(intent.expected).length) {
          state = 'unsupported';
          message = 'Câmpul sau statusul necesită o mapare Orgo verificată.';
        } else if (!Object.keys(patch).length) {
          state = superseded.length ? 'superseded' : 'synced';
          message = superseded.length
            ? 'Se păstrează datele curente; modificările vechi au fost înlocuite.'
            : 'Date confirmate în Orgo.';
        } else {
          attemptedWrite = true;
          if (claim.kind === 'photo') {
            const photo = this.decodePhoto(String(patch.logo));
            const form = new FormData();
            form.append(
              'file',
              new Blob([new Uint8Array(photo.bytes)], { type: photo.type }),
              'profile.' + photo.type.split('/')[1],
            );
            form.append('type', 'user');
            form.append('entity_id', String(member.orgoId));
            const uploaded = await this.memberTransport(
              '/api/v1/media_objects',
              { method: 'POST', body: form },
              claim,
              credentialMode,
            );
            if (typeof uploaded.contentUrl !== 'string')
              throw new BadGatewayException('Fotografie neconfirmată.');
            patch.logo = uploaded.contentUrl;
          } else {
            const outgoing: Record<string, unknown> = {};
            const custom = Object.fromEntries(
              (Array.isArray(raw.customFieldValues)
                ? (cleanProfile(raw).customFieldValues as Record<
                    string,
                    unknown
                  >[])
                : []
              ).map((f) => [String(f.field), f.value]),
            );
            for (const [key, value] of Object.entries(patch)) {
              if (key.startsWith('custom:')) custom[key.slice(7)] = value;
              else outgoing[key] = value;
            }
            if (Object.keys(patch).some((key) => key.startsWith('custom:')))
              outgoing.rawUserCustomFieldsValues = custom;
            await this.memberTransport(
              '/api/v1/users/' + member.orgoId,
              { method: 'PATCH', body: JSON.stringify(outgoing) },
              claim,
              credentialMode,
            );
          }
          const verified = await read();
          const values: Record<string, unknown> = {
            ...flattenFields(cleanProfile(verified)),
            status: verified.status,
          };
          if (
            Object.entries(patch).every(([key, value]) =>
              equalValue(values[key], value),
            )
          ) {
            Object.assign(accepted, patch);
            Object.assign(confirmedWrites, patch);
            state = 'synced';
            message = 'Modificarea a fost confirmată în Orgo.';
          } else {
            state = 'uncertain';
            message =
              'Orgo nu a confirmat toate câmpurile. Se va verifica din nou.';
            nextAttemptAt = new Date(Date.now() + retryDelay(claim.attempts));
          }
        }
      }
    } catch (error) {
      if (error instanceof ConflictException) {
        state = 'pending';
        message = 'Datele Orgo s-au schimbat. Se reia verificarea.';
        nextAttemptAt = new Date(Date.now() + 5000);
      } else if (
        error instanceof UnauthorizedException ||
        error instanceof ForbiddenException
      ) {
        state = 'permission-required';
        message =
          error instanceof ForbiddenException
            ? 'Utilizatorul care a făcut modificarea nu mai are dreptul de editare. Un administrator poate relua explicit operațiunea.'
            : 'Autentifică-te din nou în Orgo pentru sincronizarea modificărilor.';
        nextAttemptAt = new Date(Date.now() + 60000);
      } else if (
        error instanceof OrgoRequestError &&
        [401, 403].includes(error.status)
      ) {
        state = 'permission-required';
        message = credentialMode.delegated
          ? 'Orgo a refuzat accesul utilizatorului. Verifică drepturile Orgo sau autentifică-te din nou.'
          : 'Tokenul serverului nu permite scrierea în Orgo.';
        nextAttemptAt = new Date(Date.now() + 900000);
      } else if (error instanceof ServiceUnavailableException) {
        state = 'permission-required';
        message = 'Configurează tokenul serverului și centrul Orgo.';
        nextAttemptAt = new Date(Date.now() + 900000);
      } else if (
        error instanceof BadGatewayException ||
        error instanceof BadRequestException ||
        (error instanceof OrgoRequestError && !error.temporary)
      ) {
        state = 'unsupported';
        message = 'Orgo a respins operațiunea. Verifică maparea și datele.';
      } else {
        state = attemptedWrite ? 'uncertain' : 'pending';
        message = 'Orgo nu este disponibil. Sincronizarea se reia automat.';
        nextAttemptAt = new Date(
          Date.now() +
            retryDelay(
              claim.attempts,
              error instanceof OrgoRequestError ? error.retryAfterMs : 0,
            ),
        );
      }
    }
    await this.em.fork().transactional(async (tx) => {
      await tx.execute('select pg_advisory_xact_lock(9212026)');
      await tx.execute('select pg_advisory_xact_lock(19102026)');
      const operation = await tx.findOneOrFail(
        MemberSync,
        { id: claim.id },
        { refresh: true },
      );
      const m = await tx.findOneOrFail(
        ScoutMember,
        { id: claim.memberId },
        { refresh: true },
      );
      if (operation.claimToken !== claim.claimToken) return;
      if (m.revision !== revision) {
        // A successful write by this worker is a new common baseline, not an
        // independent Orgo edit that should defeat a newer local intention.
        this.recordConfirmedBase(m, confirmedWrites);
        operation.state = 'pending';
        operation.nextAttemptAt = null;
        operation.message =
          'Datele au fost actualizate. Se verifică ultima versiune.';
        return;
      }
      const custom = (
        Array.isArray(m.orgoProfile?.customFieldValues)
          ? m.orgoProfile.customFieldValues
          : []
      ).map((f) => ({ ...object(f) }));
      const baseCustom = (
        Array.isArray(m.orgoBase?.customFieldValues)
          ? m.orgoBase.customFieldValues
          : []
      ).map((f) => ({ ...object(f) }));
      for (const [key, value] of Object.entries(accepted)) {
        if (key === 'status') {
          await this.members!.applyOrgoStatus(
            tx,
            m,
            localStatus(
              value,
              this.config.get<string>('ORGO_ACTIVE_STATUS') ?? 'ACTIVE',
              this.config.get<string>('ORGO_WITHDRAWN_STATUS'),
            ),
          );
          m.remote = { ...m.remote, status: value };
        } else if (key.startsWith('custom:')) {
          const field = Number(key.slice(7));
          for (const fields of [custom, baseCustom]) {
            const existing = fields.find((f) => Number(f.field) === field);
            if (existing) existing.value = value;
            else fields.push({ field, value, media: null });
          }
        } else {
          m.orgoProfile = { ...m.orgoProfile, [key]: value };
          m.orgoBase = { ...m.orgoBase, [key]: value };
        }
      }
      if (Object.keys(accepted).some((key) => key.startsWith('custom:'))) {
        m.orgoProfile = { ...m.orgoProfile, customFieldValues: custom };
        m.orgoBase = { ...m.orgoBase, customFieldValues: baseCustom };
      }
      this.projectProfile(m);
      if (Object.keys(accepted).length) {
        m.revision++;
        m.updatedAt = new Date();
      }
      tx.create(AuditEntry, {
        actorId: claim.actorId,
        action: 'members.sync-attempt',
        entityType: 'MemberSync',
        entityId: claim.id,
        metadata: {
          credentialMode: credentialMode.delegated ? 'actor-oauth' : 'server',
          state,
        },
      });
      operation.state = state;
      operation.message = message;
      operation.nextAttemptAt = nextAttemptAt;
      operation.completedAt = [
        'synced',
        'superseded',
        'unsupported',
        'permission-required',
      ].includes(state)
        ? new Date()
        : null;
      if (superseded.length)
        tx.create(AuditEntry, {
          actorId: null,
          action: 'members.orgo-superseded',
          entityType: 'Member',
          entityId: m.id,
          metadata: { fields: superseded },
        });
    });
  }

  private async deliverOrganization(claim: MemberSync) {
    let state = 'unsupported',
      message = 'Maparea Orgo necesită verificare.';
    let attempted = false,
      nextAttemptAt: Date | null = null;
    try {
      if (this.config.get<string>('ORGO_MEMBER_WRITES_ENABLED') !== 'true')
        throw new ServiceUnavailableException(
          'Scrierea organizației Orgo nu este activată.',
        );
      await this.members!.authorizeOrganizationSync(claim);
      const em = this.em.fork(),
        m = await em.findOneOrFail(ScoutMember, { id: claim.memberId });
      if (!m.orgoId)
        throw new BadRequestException('Asociază întâi identitatea Orgo.');
      const raw = await this.request('/api/v1/users/' + m.orgoId);
      if (
        Number(raw.id) !== m.orgoId ||
        Number(object(raw.localCenter).id) !== this.settings().center
      )
        throw new BadGatewayException('Identitate Orgo din alt centru.');
      const active = activeRoles(raw),
        ending = new Set<number>(),
        desired: { role: number; unit: number | null }[] = [];
      let desiredType: number | null = null;
      let targetAssignment: ScoutAssignment | null = null;
      if (claim.kind === 'roles') {
        targetAssignment = await em.findOneOrFail(ScoutAssignment, {
          id: String(
            claim.payload.assignmentId ?? claim.payload.endedAssignmentId,
          ),
          memberId: m.id,
        });
        const roles: Record<string, number> = {
          leader: 1,
          chief: 7,
          helper: 6,
          council: 8,
          scouter: 44,
        };
        const role = roles[targetAssignment.role];
        if (!role)
          throw new BadRequestException(
            'Responsabilitatea este exclusiv locală; nu are rol Orgo echivalent.',
          );
        let unit: number | null = null;
        if (targetAssignment.unitId) {
          const local = targetAssignment.groupId
            ? await em.findOneOrFail(ScoutSubunit, {
                id: targetAssignment.groupId,
              })
            : await em.findOneOrFail(ScoutUnit, {
                id: targetAssignment.unitId,
              });
          unit = local.orgoId ?? null;
          if (!unit && !targetAssignment.groupId) {
            const sources = await em.find(ScoutUnitSource, {
              unitId: targetAssignment.unitId,
              groupId: null,
            });
            if (sources.length === 1) unit = sources[0].id;
          }
          if (!unit)
            throw new BadRequestException(
              'Unitatea/subunitatea nu are o asociere Orgo verificată.',
            );
        } else if (targetAssignment.role === 'council')
          unit = this.settings().center;
        const expired =
          targetAssignment.endedAt ||
          (targetAssignment.expiresAt &&
            targetAssignment.expiresAt <= new Date());
        const matching = active.filter(
          (r) =>
            Number(object(r.role).id) === role &&
            (Number(object(r.unit).id) || null) === unit,
        );
        if (expired) for (const r of matching) ending.add(Number(r.id));
        else {
          // A replaced chief's old queued addition must never reinstate them.
          desired.push({ role, unit });
        }
      } else {
        if (m.category) desiredType = 38 + categories.indexOf(m.category);
        if (
          m.category &&
          ['lideri', 'voluntari', 'scouteri'].includes(m.category)
        ) {
          // Adult categories are user types, not beneficiary positions in a fictional unit.
        } else {
          if (!m.unitId)
            throw new BadRequestException(
              'Alege o categorie/unitate înainte de sincronizare.',
            );
          const local = m.groupId
            ? await em.findOneOrFail(ScoutSubunit, { id: m.groupId })
            : await em.findOneOrFail(ScoutUnit, { id: m.unitId });
          let unit = local.orgoId;
          if (!unit && !m.groupId) {
            const sources = await em.find(ScoutUnitSource, {
              unitId: m.unitId,
              groupId: null,
            });
            if (sources.length === 1) unit = sources[0].id;
          }
          if (!unit)
            throw new BadRequestException(
              'Destinația locală nu are o asociere Orgo verificată.',
            );
          if (m.status === 'active') desired.push({ role: 4, unit });
          // Only replace the beneficiary assignments observed at the original edit.
          for (const r of (Array.isArray(claim.baseline.userRoles)
            ? claim.baseline.userRoles
            : []
          ).map(object))
            if (
              Number(r.roleId) === 4 &&
              Number(r.unitId) !== unit &&
              !r.dateEnded
            )
              ending.add(Number(r.id));
        }
      }
      for (const item of desired) {
        const role = await this.request('/api/v1/roles/' + item.role);
        if (role.isUserType === true)
          throw new BadRequestException(
            'Tipul principal de membru se modifică prin repartizare, nu prin atribuirea unei responsabilități.',
          );
        if (item.unit && item.unit !== this.settings().center) {
          const unit = await this.request('/api/v1/units/' + item.unit);
          if (
            Number(object(unit.localCenter).id) !== this.settings().center ||
            Number(object(unit.unitType).id) !==
              Number(object(role.unitType).id)
          )
            throw new BadRequestException(
              'Rolul nu corespunde tipului de unitate Orgo.',
            );
        }
      }
      if (desiredType && Number(object(raw.type).id) !== desiredType) {
        const type = await this.request('/api/v1/roles/' + desiredType);
        if (importedCategory({ type }) !== m.category)
          throw new BadRequestException(
            'Categoria Orgo nu corespunde mapării locale.',
          );
        const baseline = object(claim.baseline.type).id;
        if (
          baseline != null &&
          Number(object(raw.type).id) !== Number(baseline)
        )
          throw new BadRequestException(
            'Tipul de membru a fost schimbat în Orgo; verifică repartizarea locală.',
          );
        attempted = true;
        await this.request('/api/v1/users/' + m.orgoId, {
          type: '/api/v1/roles/' + desiredType,
        });
      }
      // End-date individual roles to preserve their history. Never delete them.
      for (const role of active.filter((r) => ending.has(Number(r.id)))) {
        attempted = true;
        await this.request('/api/v1/user_roles/' + Number(role.id), {
          dateEnded: (
            targetAssignment?.endedAt ?? new Date()
          ).toLocaleDateString('en-CA', {
            timeZone: 'Europe/Bucharest',
          }),
        });
      }
      const remaining = active.filter((r) => !ending.has(Number(r.id)));
      const additions = desired.filter(
        (d) =>
          !remaining.some(
            (r) =>
              Number(object(r.role).id) === d.role &&
              (Number(object(r.unit).id) || null) === d.unit,
          ),
      );
      if (additions.length) {
        if (claim.payload.roleCreateStarted === true) {
          state = 'uncertain';
          nextAttemptAt = new Date(Date.now() + 900000);
          throw new BadRequestException(
            'O atribuire anterioară poate fi reușită. Verifică rolul în Orgo înainte de o nouă creare.',
          );
        }
        await em.nativeUpdate(
          MemberSync,
          { id: claim.id },
          { payload: { ...claim.payload, roleCreateStarted: true } },
        );
        for (const d of additions) {
          attempted = true;
          await this.serverRequest('/api/v1/user_roles', 'POST', {
            user: '/api/v1/users/' + m.orgoId,
            role: '/api/v1/roles/' + d.role,
            unit: d.unit
              ? (d.unit === this.settings().center && d.role === 8
                  ? '/api/v1/local_centers/'
                  : '/api/v1/units/') + d.unit
              : null,
          });
        }
      }
      const verified = await this.request('/api/v1/users/' + m.orgoId),
        roles = activeRoles(verified);
      if (
        (desiredType && Number(object(verified.type).id) !== desiredType) ||
        desired.some(
          (d) =>
            !roles.some(
              (r) =>
                Number(object(r.role).id) === d.role &&
                (Number(object(r.unit).id) || null) === d.unit,
            ),
        ) ||
        roles.some((r) => ending.has(Number(r.id)))
      ) {
        state = 'uncertain';
        message = 'Rolurile Orgo nu sunt încă confirmate.';
        nextAttemptAt = new Date(Date.now() + retryDelay(claim.attempts));
      } else {
        state = 'synced';
        message = 'Organizarea a fost confirmată în Orgo.';
      }
    } catch (error) {
      if (
        error instanceof OrgoRequestError &&
        [400, 401, 403, 422].includes(error.status)
      )
        await this.em
          .fork()
          .nativeUpdate(
            MemberSync,
            { id: claim.id },
            { payload: { ...claim.payload, roleCreateStarted: false } },
          );
      if (
        error instanceof ForbiddenException ||
        error instanceof ServiceUnavailableException ||
        (error instanceof OrgoRequestError && [401, 403].includes(error.status))
      ) {
        state = 'permission-required';
        message = 'Verifică autorizarea actuală și drepturile de scriere Orgo.';
        nextAttemptAt = new Date(Date.now() + 900000);
      } else if (error instanceof BadRequestException) message = error.message;
      else {
        state = attempted ? 'uncertain' : 'pending';
        message = 'Verificarea Orgo se va relua.';
        nextAttemptAt = new Date(Date.now() + retryDelay(claim.attempts));
      }
    }
    await this.em.fork().transactional(async (tx) => {
      await tx.execute('select pg_advisory_xact_lock(19102026)');
      const job = await tx.findOneOrFail(
        MemberSync,
        { id: claim.id },
        { refresh: true },
      );
      if (job.claimToken !== claim.claimToken) return;
      job.state = state;
      job.message = message;
      job.nextAttemptAt = nextAttemptAt;
      job.completedAt = state === 'synced' ? new Date() : null;
      tx.create(AuditEntry, {
        actorId: claim.actorId,
        action: 'members.sync-attempt',
        entityType: 'MemberSync',
        entityId: claim.id,
        metadata: { state, credentialMode: 'server', kind: claim.kind },
      });
    });
  }
}
