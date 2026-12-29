import type { MemberOrgoService } from '../members/orgo.service';
import { identityEvidence } from '../members/orgo-identity';
import { hasRole } from '../auth/guards/roles.guard';
import { RequestContext } from '@mikro-orm/core';
import { MembersService } from '../members/members.service';
import {
  MemberFamilyLink,
  MemberSync,
  ScoutMember,
  ScoutUnit,
} from '../members/entities/member.entity';
import {
  nationalIntervals,
  OrgoNationalService,
} from './orgo-national.service';
import {
  admissionEvidence,
  admissionTariff,
  receiptAllocated,
  memberAdmissionTariff,
  resolveAdmissionEvidence,
} from './admission-ledger';
import { AdmissionAllocation } from './entities/admission-allocation.entity';
import { isImportedInactive } from '../members/member.types';
import { EntityManager } from '@mikro-orm/postgresql';
import {
  collectionAllowed,
  collectionAllowedFor,
} from '../members/member-collection';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Inject,
  Optional,
  Logger,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { CurrentUser } from '../users/users.types';
import { UserRole } from '../users/entities/user-role.enum';
import { AuditEntry } from '../audit/entities/audit-entry.entity';
import { operationContext } from '../audit/operation-context';
import {
  MembershipAllocation as Allocation,
  MembershipCheckout as Checkout,
  MembershipNationalBatch as Batch,
  MembershipNationalItem as Item,
  MembershipObligation as Obligation,
  MembershipPeriod as Period,
  MembershipRosterSync as RosterSync,
  MembershipProviderEvent as Event,
  MembershipReceipt as Receipt,
  MembershipPayout as Payout,
  MembershipPaymentSettings as PaymentSettings,
  MembershipPaymentProviderConfig as ProviderConfig,
} from './entities/membership.entity';
import {
  BASELINE_PLANS,
  DEFAULT_PROCESSING_FEES,
  cardPaymentAmount,
  bani,
  date,
  identifier,
  membershipPeriodFor,
  isNewOrgoMember,
  plan,
  record,
  text,
  uuid,
  type Prices,
} from './membership.rules';
import { NetopiaService } from './netopia.service';
import { StripeService } from './stripe.service';
import type {
  NetopiaConfiguration,
  PaymentProviderConfiguration,
  PaymentProviderName,
  StripeConfiguration,
  VerifiedPaymentEvent,
} from './payment-provider';
import { PaymentConfigurationService } from './payment-configuration.service';
import { PaymentNotSubmittedException } from './payment-provider';
import {
  OrgoRosterService,
  parseOrgoRoster,
  type OrgoRosterMember,
} from './orgo-roster.service';

type ReceiptCorrection = {
  allocationId: string;
  receiptId: string;
  obligationId: string;
  amountBani: number;
  note: string;
};

const MEMBERSHIP_TERMS_VERSION = '2026-10-01';

const hash = (value: string | Buffer) =>
  createHash('sha256').update(value).digest('hex');

const beneficiaryDisplayName = (memberName: string) => {
  const name = memberName.trim().split(/\s+/);
  return [
    name[0],
    ...name.slice(1).map((part) => `${part.charAt(0).toUpperCase()}.`),
  ].join(' ');
};

@Injectable()
export class MembershipService {
  private readonly logger = new Logger(MembershipService.name);
  constructor(
    private readonly em: EntityManager,
    private readonly netopia: NetopiaService,
    private readonly stripe: StripeService,
    private readonly paymentConfigurations: PaymentConfigurationService,
    private readonly orgoRoster: OrgoRosterService,
    @Optional() private readonly orgoNational?: OrgoNationalService,
    @Optional()
    @Inject('MEMBER_ORGO_SERVICE')
    private readonly memberOrgo?: MemberOrgoService,
    @Optional() private readonly members?: MembersService,
  ) {}

  private async paymentSettings(em = this.em) {
    return (
      (await em.findOne(PaymentSettings, { id: 'membership' })) ??
      em.create(PaymentSettings, {
        id: 'membership',
        activeProvider: 'netopia',
        activeEnvironment: 'sandbox',
      })
    );
  }

  private async providerSummary(
    activeProvider: PaymentProviderName,
    activeEnvironment: string,
    em = this.em,
  ) {
    const vaultReady = this.paymentConfigurations.vaultReady();
    const settings = await this.paymentSettings(em);
    return {
      activeProvider,
      activeEnvironment,
      vaultReady,
      providers: (await this.paymentConfigurations.summaries(em)).map(
        (provider) => ({
          ...provider,
          ready: vaultReady && provider.ready,
          processingFee: this.processingFee(settings, provider.id),
        }),
      ),
    };
  }

  private processingFee(
    settings: PaymentSettings,
    provider: PaymentProviderName,
  ) {
    return (
      settings.processingFees?.[provider] ?? DEFAULT_PROCESSING_FEES[provider]
    );
  }

  private adjustedAmount(contributionBani: number, settings: PaymentSettings) {
    const fee = this.processingFee(
      settings,
      settings.activeProvider as PaymentProviderName,
    );
    return cardPaymentAmount(
      contributionBani,
      fee.percentageBasisPoints,
      fee.fixedBani,
    );
  }

  private adjustPrices(prices: Prices, settings: PaymentSettings): Prices {
    return Object.fromEntries(
      Object.entries(prices).map(([key, price]) => {
        const baseBani = price.baseBani ?? price.totalBani;
        return [
          key,
          {
            ...price,
            baseBani,
            totalBani: this.adjustedAmount(baseBani, settings),
          },
        ];
      }),
    ) as Prices;
  }

  private async publishCurrentPrices(
    em: EntityManager,
    settings: PaymentSettings,
  ) {
    const period = await em.findOne(Period, { active: true });
    if (!period) return;
    const previousPrices = JSON.stringify(period.prices);
    let changed = false;
    period.prices = this.adjustPrices(period.prices, settings);
    const candidates = (
      await em.find(Obligation, {
        periodId: period.id,
      })
    ).filter(
      (obligation) =>
        !obligation.reviewState &&
        obligation.totalBani !== period.prices[plan(obligation.plan)].totalBani,
    );
    const protectedIds = new Set<string>();
    if (candidates.length) {
      const obligationId = { $in: candidates.map((item) => item.id) };
      const allocations = await em.find(Allocation, {
        obligationId,
        reversed: false,
      });
      const checkouts = await em.find(Checkout, {
        obligationId,
        state: { $in: ['starting', 'pending', 'unknown'] },
      });
      const items = await em.find(Item, { obligationId });
      for (const entry of [...allocations, ...checkouts, ...items])
        if (entry.obligationId) protectedIds.add(entry.obligationId);
    }
    for (const obligation of candidates) {
      if (protectedIds.has(obligation.id) || obligation.nationalDirectBani > 0)
        continue;
      const total = period.prices[plan(obligation.plan)].totalBani;
      if (obligation.totalBani !== total) {
        obligation.totalBani = total;
        changed = true;
      }
    }
    if (!changed && previousPrices === JSON.stringify(period.prices)) return;
    this.audit(
      em,
      settings.updatedBy ?? undefined,
      'prices.adjusted',
      period.id,
      { provider: settings.activeProvider, prices: period.prices },
    );
  }

  private staff(user: CurrentUser) {
    if (
      !user.roles.some((role) =>
        [UserRole.Admin, UserRole.FinanceManager, UserRole.SuperAdmin].includes(
          role,
        ),
      )
    )
      throw new ForbiddenException();
  }

  private isFinancialStaff(user: CurrentUser) {
    return user.roles.some((role) =>
      [UserRole.Admin, UserRole.FinanceManager, UserRole.SuperAdmin].includes(
        role,
      ),
    );
  }

  async accountingRecords(user: CurrentUser) {
    this.staff(user);
    const em = this.em.fork();
    const [
      periods,
      obligations,
      receipts,
      allocations,
      admissions,
      attempts,
      members,
    ] = await Promise.all([
      em.find(Period, {}, { orderBy: { startsOn: 'desc' } }),
      em.find(Obligation, {}, { orderBy: { memberName: 'asc', id: 'asc' } }),
      em.find(Receipt, {}, { orderBy: { createdAt: 'desc', id: 'asc' } }),
      em.find(Allocation, {}, { orderBy: { id: 'asc' } }),
      em.find(AdmissionAllocation, { reversed: false }),
      em.find(Checkout, { purpose: 'admission' }),
      em.find(
        ScoutMember,
        { orgoId: { $ne: null } },
        {
          fields: [
            'name',
            'orgoId',
            'structureId',
            'structureConfirmed',
            'status',
          ],
        },
      ),
    ]);
    const candidates = new Map(
      this.buildAdmissionCandidates(
        obligations,
        members,
        admissions,
        attempts,
        receipts,
      ).map((c) => [c.orgoUserId, c]),
    );
    const paid = new Map<string, number>();
    const used = new Map<string, number>();
    for (const a of [...allocations, ...admissions]) {
      if (!a.reversed)
        used.set(a.receiptId, (used.get(a.receiptId) ?? 0) + a.amountBani);
    }
    for (const entry of allocations) {
      if (!entry.reversed)
        paid.set(
          entry.obligationId,
          (paid.get(entry.obligationId) ?? 0) + entry.amountBani,
        );
    }
    return {
      periods,
      receipts: receipts.map((r) => ({
        id: r.id,
        method: r.method,
        periodId: r.periodId,
        amountBani: r.amountBani,
        refundedBani: r.refundedBani,
        reviewRequired: r.reviewRequired,
        receivedOn: r.receivedOn,
        reference: r.reference,
        admissionBani: admissions
          .filter((a) => a.receiptId === r.id)
          .reduce((sum, a) => sum + a.amountBani, 0),
        availableBani:
          r.checkoutId || r.reviewRequired
            ? 0
            : r.amountBani - r.refundedBani - (used.get(r.id) ?? 0),
      })),
      allocations,
      obligations: obligations.map((o) => {
        const c = candidates.get(o.orgoUserId)!;
        return {
          id: o.id,
          memberName: o.memberName,
          periodId: o.periodId,
          orgoUserId: o.orgoUserId,
          structureId: c.structureId,
          inactive: c.status !== 'active',
          nationalDirectBani: o.nationalDirectBani ?? 0,
          reviewState: o.reviewState,
          admissionPaid: c.paid,
          admissionBlocked: c.blocked,
          admissionReceivedBani: c.receivedBani,
          admissionExpectedBani: c.expectedBani,
          totalBani: o.totalBani,
          paidBani: (paid.get(o.id) ?? 0) + (o.nationalDirectBani ?? 0),
        };
      }),
    };
  }

  async receiptPreview(user: CurrentUser, id: string) {
    const em = this.em.fork();
    const row = await em.findOneOrFail(Obligation, { id });
    await this.feeAccess(em, user, row, true);
    const period = await em.findOneOrFail(Period, { id: row.periodId });
    return {
      id,
      memberName: row.memberName,
      periodId: period.id,
      period: period.name,
      active: period.active,
      totalBani: row.totalBani,
      paidBani: await this.balance(em, id),
    };
  }

  async personalBalances(user: CurrentUser) {
    if (!user.orgoConnection?.orgoUserId) return [];
    const em = this.em.fork();
    const rows = await em.find(Obligation, {
      orgoUserId: user.orgoConnection.orgoUserId,
    });
    const result: {
      id: string;
      period: string;
      totalBani: number;
      paidBani: number;
    }[] = [];
    for (const row of rows) {
      const period = await em.findOneOrFail(Period, { id: row.periodId });
      if (await collectionAllowed(em, row.orgoUserId, period.startsOn))
        result.push({
          id: row.id,
          period: period.name,
          totalBani: row.totalBani,
          paidBani: await this.balance(em, row.id),
        });
    }
    return result;
  }

  private async feeAccess(
    em: EntityManager,
    user: CurrentUser,
    obligation: Obligation,
    write: boolean,
  ) {
    if (this.isFinancialStaff(user)) return;
    const member = await em.findOne(
      ScoutMember,
      {
        orgoId: obligation.orgoUserId,
      },
      { refresh: true },
    );
    if (!member || !this.members) throw new ForbiddenException();
    const access = await this.members.access(em, user, member);
    if (!(write ? access.recordFees : access.fees))
      throw new ForbiddenException();
  }

  async inspectNational(
    user: CurrentUser,
    obligationId: string,
    delegated: boolean,
  ) {
    this.staff(user);
    if (!this.orgoNational) throw new ServiceUnavailableException();
    const em = this.em.fork();
    const row = await em.findOneOrFail(Obligation, { id: uuid(obligationId) });
    const period = await em.findOneOrFail(Period, { id: row.periodId });
    const price = period.prices[plan(row.plan)];
    const check = await this.orgoNational.inspect(
      user.id,
      {
        orgoUserId: row.orgoUserId,
        startsOn: period.startsOn,
        endsOn: period.endsOn,
        amountBani: row.nationalBani,
      },
      delegated,
    );
    const item = await em.findOne(Item, { obligationId });
    const open = await this.openDuesCheckouts(em, obligationId);
    return {
      state: check.evidence?.reason === 'unpaid' ? 'unpaid' : check.state,
      evidence: check.evidence ?? null,
      obligationId,
      orgoId: row.orgoUserId,
      periodId: row.periodId,
      baseBani: price?.baseBani ?? null,
      totalBani: row.totalBani,
      paidBani: await this.balance(em, row.id),
      nationalDirectBani: row.nationalDirectBani,
      reviewState: row.reviewState,
      settlementState: item?.orgoState ?? null,
      pendingCheckout: open.length > 0,
      checkouts: open.map((c) => ({
        state: c.state,
        createdAt: c.createdAt.toISOString(),
        reviewRequired: c.reviewRequired,
        provider: c.provider,
        amountBani: c.amountBani,
      })),
    };
  }

  private async openDuesCheckouts(em: EntityManager, obligationId: string) {
    const open = await em.find(Checkout, {
      obligationId,
      state: { $in: ['starting', 'pending', 'unknown'] },
    });
    return open.filter((c) => c.purpose !== 'admission');
  }

  // Only for fully covered fees under the financial lock. Keep the provider
  // state intact. A late callback must enter manual review, never auto-allocate.
  private async holdOldAttempts(
    em: EntityManager,
    attempts: Checkout[],
    user: CurrentUser,
  ) {
    for (const c of attempts) {
      if (
        c.state === 'starting' ||
        !(c.createdAt instanceof Date) ||
        !(Date.now() - c.createdAt.getTime() > 48 * 60 * 60 * 1000) ||
        (await em.findOne(Receipt, { checkoutId: c.id }))
      )
        return false;
    }
    for (const c of attempts) {
      if (!c.reviewRequired)
        this.audit(em, user.id, 'checkout.held-after-settlement', c.id, {
          obligationId: c.obligationId,
          state: c.state,
        });
      c.reviewRequired = true;
    }
    return true;
  }

  private async correctionRow(em: EntityManager, obligationId: string) {
    const row = await em.findOneOrFail(Obligation, { id: uuid(obligationId) });
    const period = await em.findOneOrFail(Period, { id: row.periodId });
    const price = period.prices[plan(row.plan)];
    const member = await em.findOne(ScoutMember, { orgoId: row.orgoUserId });
    if (
      !period.active ||
      !price?.baseBani ||
      price.totalBani !== row.totalBani ||
      row.totalBani - price.baseBani !== 500 ||
      price.nationalBani !== row.nationalBani ||
      !member ||
      member.status !== 'active' ||
      member.supersededById ||
      !(await collectionAllowed(em, row.orgoUserId, period.startsOn)) ||
      (await em.findOne(Item, { obligationId: row.id })) ||
      (await this.openDuesCheckouts(em, row.id)).length
    )
      throw new ConflictException(
        'Verifică fișa, tariful și transferurile existente.',
      );
    return { row, period, member, base: price.baseBani };
  }

  private async correctReceipt(
    user: CurrentUser,
    input: ReceiptCorrection,
    apply: (
      em: EntityManager,
      source: Awaited<ReturnType<MembershipService['correctionRow']>>,
      receipt: Receipt,
      allocation: Allocation,
      reason: string,
    ) => Promise<void>,
  ) {
    if (!hasRole(user.roles, UserRole.Admin)) throw new ForbiddenException();
    const reason = text(input.note, 160);
    return this.em.fork().transactional(async (em) => {
      await em.execute('select pg_advisory_xact_lock(9212026)');
      await em.execute('select pg_advisory_xact_lock(19102026)');
      const source = await this.correctionRow(em, input.obligationId);
      const receipt = await em.findOneOrFail(Receipt, {
        id: uuid(input.receiptId),
      });
      const allocation = await em.findOneOrFail(Allocation, {
        id: uuid(input.allocationId),
      });
      if (
        allocation.reversed ||
        allocation.receiptId !== receipt.id ||
        allocation.obligationId !== source.row.id ||
        receipt.periodId !== source.period.id ||
        receipt.reviewRequired ||
        receipt.refundedBani ||
        allocation.amountBani !== receipt.amountBani ||
        (await receiptAllocated(em, receipt.id)) !== receipt.amountBani ||
        receipt.amountBani + source.row.nationalDirectBani !==
          source.row.totalBani ||
        (await this.balance(em, source.row.id)) !== source.row.totalBani
      )
        throw new ConflictException(
          'Încasarea sau alocarea nu mai corespunde.',
        );
      await apply(em, source, receipt, allocation, reason);
      await em.flush();
      if (
        (await receiptAllocated(em, receipt.id)) !== receipt.amountBani ||
        (await this.balance(em, source.row.id)) !== source.row.totalBani
      )
        throw new ConflictException('Sold inconsistent după corecție.');
      return { id: receipt.id, success: true };
    });
  }

  correctBankReceipt(
    user: CurrentUser,
    input: ReceiptCorrection & {
      expectedAmountBani: number;
      expectedReceivedOn: string;
      receivedOn: string;
    },
  ) {
    return this.correctReceipt(
      user,
      input,
      async (em, { row, base }, receipt, allocation, reason) => {
        const amount = bani(input.amountBani);
        const receivedOn = date(input.receivedOn);
        const delta =
          Date.parse(receivedOn) - Date.parse(date(input.expectedReceivedOn));
        if (
          receipt.method !== 'bank' ||
          receipt.checkoutId ||
          receipt.payoutId ||
          row.reviewState ||
          row.nationalDirectBani !== row.nationalBani ||
          !row.nationalDirectEvidence ||
          receipt.amountBani !== input.expectedAmountBani ||
          receipt.amountBani - amount !== 500 ||
          amount + row.nationalDirectBani !== base ||
          receipt.receivedOn !== input.expectedReceivedOn ||
          ![0, 86400000].includes(delta) ||
          !(await this.hasCleanManualReceipts(em, row.id))
        )
          throw new ConflictException(
            'Corecția nu corespunde încasării și tarifului de bază.',
          );
        const snapshot = () => ({
          receivedOn: receipt.receivedOn,
          amountBani: receipt.amountBani,
          allocatedBani: allocation.amountBani,
          totalBani: row.totalBani,
        });
        const before = snapshot();
        receipt.receivedOn = receivedOn;
        receipt.amountBani = allocation.amountBani = amount;
        row.totalBani = base;
        this.audit(em, user.id, 'receipt.bank-corrected', receipt.id, {
          allocationId: allocation.id,
          obligationId: row.id,
          before,
          after: snapshot(),
          reason,
        });
      },
    );
  }

  async splitCardExcess(
    user: CurrentUser,
    input: ReceiptCorrection & { targetObligationId: string },
  ) {
    if (!hasRole(user.roles, UserRole.Admin)) throw new ForbiddenException();
    const amount = bani(input.amountBani);
    const paid = await this.inspectNational(user, input.obligationId, false);
    const due = await this.inspectNational(
      user,
      input.targetObligationId,
      false,
    );
    if (
      paid.state !== 'synced' ||
      paid.evidence?.orgoPaidBani !== amount ||
      paid.evidence.orgoDueBani !== 0 ||
      paid.evidence.currency !== 'RON' ||
      due.state !== 'unpaid' ||
      due.evidence?.orgoPaidBani !== 0 ||
      due.evidence.currency !== 'RON'
    )
      throw new ConflictException('Situațiile ONCR nu justifică împărțirea.');
    return this.correctReceipt(
      user,
      input,
      async (em, source, receipt, allocation, reason) => {
        const dest = await this.correctionRow(em, input.targetObligationId);
        const { row, period } = source;
        const target = dest.row;
        const checkout = receipt.checkoutId
          ? await em.findOne(Checkout, { id: receipt.checkoutId })
          : null;
        const family = await em.find(MemberFamilyLink, {
          memberId: { $in: [source.member.id, dest.member.id] },
        });
        const surname = (m: ScoutMember) =>
          m.name.trim().split(/\s+/)[0].toLowerCase();
        const interval = paid.evidence?.intervalId;
        if (
          row.id === target.id ||
          row.periodId !== target.periodId ||
          row.periodId !== paid.periodId ||
          target.periodId !== due.periodId ||
          row.orgoUserId !== paid.orgoId ||
          target.orgoUserId !== due.orgoId ||
          !interval ||
          !nationalIntervals(period).has(interval) ||
          due.evidence?.intervalId !== interval ||
          row.nationalBani !== amount ||
          due.evidence.orgoDueBani !== target.nationalBani ||
          row.nationalDirectBani ||
          target.nationalDirectBani ||
          row.reviewState !== 'national_overlap' ||
          target.reviewState ||
          (await this.balance(em, target.id)) !== 0 ||
          dest.base !== amount ||
          source.member.structureId !== dest.member.structureId ||
          (family.length === 2
            ? family[0].familyId !== family[1].familyId
            : !surname(source.member) ||
              surname(source.member) !== surname(dest.member)) ||
          receipt.method !== 'card' ||
          !checkout ||
          checkout.obligationId !== row.id ||
          checkout.periodId !== period.id ||
          checkout.amountBani !== receipt.amountBani ||
          checkout.purpose !== 'membership' ||
          checkout.state !== 'succeeded' ||
          checkout.reviewRequired
        )
          throw new ConflictException(
            'Verifică familia, soldurile și încasarea cu cardul.',
          );
        const before = {
          allocatedBani: allocation.amountBani,
          reviewState: row.reviewState,
          nationalDirectBani: row.nationalDirectBani,
          targetTotalBani: target.totalBani,
        };
        row.nationalDirectBani = amount;
        row.nationalDirectEvidence = JSON.stringify({
          checkedAt: new Date().toISOString(),
          actorId: user.id,
          paidBani: amount,
          amountBani: amount,
          orgoUserId: row.orgoUserId,
          startsOn: period.startsOn,
          endsOn: period.endsOn,
          evidence: paid.evidence,
        });
        row.reviewState = row.reviewReason = null;
        allocation.amountBani -= amount;
        target.totalBani = dest.base;
        const share = em.create(Allocation, {
          receiptId: receipt.id,
          obligationId: target.id,
          amountBani: amount,
          actorId: user.id,
          note: reason,
        });
        em.persist(share);
        await em.flush();
        if ((await this.balance(em, target.id)) !== target.totalBani)
          throw new ConflictException('Sold incorect la destinație.');
        this.audit(em, user.id, 'receipt.excess-split', receipt.id, {
          allocationId: allocation.id,
          obligationId: row.id,
          targetAllocationId: share.id,
          targetObligationId: target.id,
          reason,
          before,
          after: {
            allocatedBani: allocation.amountBani,
            reviewState: row.reviewState,
            nationalDirectBani: amount,
            targetTotalBani: target.totalBani,
            targetAllocatedBani: share.amountBani,
          },
        });
      },
    );
  }

  async acceptPaidBase(user: CurrentUser, obligationId: string, note: string) {
    this.staff(user);
    const reason = text(note, 160);
    return this.mutate(async (em) => {
      const row = await em.findOneOrFail(
        Obligation,
        { id: uuid(obligationId) },
        { refresh: true },
      );
      const period = await em.findOneOrFail(Period, { id: row.periodId });
      const price = period.prices[plan(row.plan)];
      const paid = await this.balance(em, row.id);
      if (
        !period.active ||
        row.reviewState ||
        !price?.baseBani ||
        price.baseBani !== paid ||
        row.totalBani !== price.totalBani ||
        row.totalBani - paid !== 500 ||
        row.nationalBani !== price.nationalBani ||
        !(await collectionAllowed(em, row.orgoUserId, period.startsOn)) ||
        !(await this.hasCleanManualReceipts(em, row.id)) ||
        (await em.findOne(Item, { obligationId: row.id })) ||
        !(await this.holdOldAttempts(
          em,
          await this.openDuesCheckouts(em, row.id),
          user,
        ))
      )
        throw new ConflictException(
          'Verifică tariful de bază, soldul, încasările și transferurile existente.',
        );
      const beforeBani = row.totalBani;
      row.totalBani = price.baseBani;
      this.audit(em, user.id, 'obligation.base-accepted', row.id, {
        beforeBani,
        afterBani: row.totalBani,
        paidBani: paid,
        reason,
      });
      return { id: row.id, success: true };
    });
  }

  // Orgo reads happen before taking the shared financial lock.
  async refreshNational(user: CurrentUser, input: unknown) {
    const b = record(input);
    const obligationId = uuid(b.obligationId);
    return this.verifyNationalCredit(obligationId, user);
  }

  // Payment callers have already resolved the exact beneficiary. They use only
  // server read credentials and never impersonate a financial administrator.
  private async verifyNationalCredit(
    obligationId: string,
    user?: CurrentUser,
    payment = false,
  ) {
    const authorize = async (em: EntityManager, row: Obligation) => {
      if (!payment) return this.feeAccess(em, user!, row, false);
      if (user && user.orgoConnection?.orgoUserId !== row.orgoUserId)
        throw new ForbiddenException();
      const period = await em.findOneOrFail(Period, { id: row.periodId });
      if (!(await collectionAllowed(em, row.orgoUserId, period.startsOn)))
        throw new ForbiddenException();
    };
    const initial = await this.em.findOneOrFail(Obligation, {
      id: obligationId,
    });
    await authorize(this.em, initial);
    const period = await this.em.findOneOrFail(Period, {
      id: initial.periodId,
    });
    const expected = {
      plan: initial.plan,
      totalBani: initial.totalBani,
      periodId: initial.periodId,
    };
    if (!this.orgoNational)
      throw new ServiceUnavailableException(
        'Verificarea Orgo nu este disponibilă.',
      );
    const target = {
      orgoUserId: initial.orgoUserId,
      startsOn: period.startsOn,
      endsOn: period.endsOn,
      amountBani: initial.nationalBani,
    };
    const checked = await this.orgoNational.synchronize(
      payment ? undefined : user!.id,
      target,
      false,
    );
    if (payment && checked.state === 'failed')
      throw new ServiceUnavailableException(
        'Cotizația nu a putut fi verificată în Orgo. Reîncearcă înainte de a plăti.',
      );
    if (payment && checked.state === 'pending_approval')
      throw new ConflictException(
        'Există o plată în curs de aprobare în Orgo. Verifică situația înainte de o nouă plată.',
      );
    if (checked.state !== 'synced' && checked.state !== 'partially_paid')
      return {
        state: checked.evidence?.reason === 'unpaid' ? 'unpaid' : checked.state,
        message: checked.message,
        reason: checked.evidence?.reason,
      };
    const creditBani =
      checked.state === 'synced' ? initial.nationalBani : checked.paidBani;
    if (
      !Number.isSafeInteger(creditBani) ||
      creditBani! <= 0 ||
      creditBani! > initial.nationalBani
    )
      throw new ServiceUnavailableException(
        'Suma confirmată în Orgo este invalidă.',
      );
    return this.mutate(async (em) => {
      const o = await em.findOneOrFail(
        Obligation,
        { id: obligationId },
        { refresh: true },
      );
      await authorize(em, o);
      if (
        o.orgoUserId !== target.orgoUserId ||
        o.periodId !== expected.periodId ||
        o.plan !== expected.plan ||
        o.totalBani !== expected.totalBani ||
        o.nationalBani !== target.amountBani
      )
        throw new ConflictException(
          'Cotizația s-a schimbat. Reîncearcă verificarea.',
        );
      if ((o.nationalDirectBani ?? 0) >= creditBani!)
        return { state: checked.state, message: checked.message };
      const items = await em.find(Item, { obligationId });
      // A confirmed local settlement already accounts for the national amount.
      if (items.length && items.every((item) => item.orgoState === 'synced'))
        return {
          state: 'synced',
          message: 'Național confirmat prin transferul centrului.',
        };
      const price = period.prices[plan(o.plan)];
      const base = price.baseBani ?? o.totalBani;
      const centerPaid =
        (await this.balance(em, o.id)) - (o.nationalDirectBani ?? 0);
      const attempts = await this.openDuesCheckouts(em, obligationId);
      // Older manual receipts included the published processing difference.
      // Only a full, verified complement may settle that exact published total.
      const publishedMatch =
        checked.state === 'synced' &&
        o.totalBani === price.totalBani &&
        o.nationalBani === price.nationalBani &&
        o.totalBani - base === 500 &&
        centerPaid + creditBani! === o.totalBani &&
        (await this.hasCleanManualReceipts(em, obligationId));
      const targetTotal = publishedMatch ? o.totalBani : base;
      const fullyCovered =
        publishedMatch ||
        (checked.state === 'synced' &&
          centerPaid + creditBani! === base &&
          o.nationalBani === price.nationalBani &&
          o.totalBani === price.totalBani &&
          (await this.hasCleanManualReceipts(em, obligationId)));
      const resolvingOverlap =
        o.reviewState === 'national_overlap' && fullyCovered;
      if (
        (o.reviewState && !resolvingOverlap) ||
        items.length ||
        (attempts.length &&
          !(
            fullyCovered &&
            !payment &&
            user &&
            this.isFinancialStaff(user) &&
            (await this.holdOldAttempts(em, attempts, user))
          )) ||
        centerPaid > targetTotal - creditBani!
      ) {
        for (const checkout of attempts) checkout.reviewRequired = true;
        if (!o.reviewState) {
          o.reviewState = 'national_overlap';
          o.reviewReason =
            'Național confirmat în Orgo; verifică suprapunerea cu încasările sau transferurile existente.';
          this.audit(em, user?.id, 'national.overlap', o.id, {
            beforeState: null,
            afterState: o.reviewState,
          });
        }
        await em.flush();
        return { state: 'review', message: o.reviewReason };
      }
      const before = {
        totalBani: o.totalBani,
        paidBani: centerPaid + (o.nationalDirectBani ?? 0),
        reviewState: o.reviewState,
      };
      if (resolvingOverlap) {
        o.reviewState = null;
        o.reviewReason = null;
      }
      o.totalBani = targetTotal;
      o.nationalDirectBani = creditBani!;
      o.nationalDirectEvidence = JSON.stringify({
        checkedAt: new Date().toISOString(),
        evidence: checked.evidence,
        actorId: user?.id ?? null,
        paidBani: creditBani,
        ...target,
        message: checked.message,
      });
      this.audit(em, user?.id, 'national.imported', o.id, {
        before,
        after: {
          totalBani: o.totalBani,
          paidBani: centerPaid + creditBani!,
          reviewState: o.reviewState,
        },
        nationalBani: creditBani,
        periodId: o.periodId,
        ...(publishedMatch && { centerPaid, targetTotal, resolvingOverlap }),
      });
      await em.flush();
      return { state: checked.state, message: checked.message };
    });
  }

  private async hasCleanManualReceipts(
    em: EntityManager,
    obligationId: string,
  ) {
    const allocations = await em.find(Allocation, {
      obligationId,
      reversed: false,
    });
    const ids = [...new Set(allocations.map((a) => a.receiptId))];
    if (!ids.length) return false;
    const receipts = await em.find(
      Receipt,
      { id: { $in: ids } },
      { refresh: true },
    );
    return (
      receipts.length === ids.length &&
      receipts.every(
        (r) =>
          (r.method === 'bank' || r.method === 'cash') &&
          !r.checkoutId &&
          !r.reviewRequired &&
          !r.refundedBani,
      )
    );
  }

  async refreshMemberNational(user: CurrentUser, memberId: string) {
    const member = await this.em.findOneOrFail(ScoutMember, {
      id: uuid(memberId),
    });
    if (
      !this.members ||
      !(await this.members.access(this.em, user, member)).fees
    )
      throw new ForbiddenException();
    const period = await this.ensureCurrentPeriod();
    const obligation = member.orgoId
      ? await this.em.findOne(Obligation, {
          periodId: period.id,
          orgoUserId: member.orgoId,
        })
      : null;
    if (!obligation) return { state: 'absent' };
    return this.refreshNational(user, { obligationId: obligation.id });
  }

  async refreshNationalBatch(user: CurrentUser, input: unknown) {
    const body = record(input);
    if (!Array.isArray(body.memberIds) || body.memberIds.length > 10)
      throw new BadRequestException('Selectează cel mult 10 membri.');
    const ids = [...new Set(body.memberIds.map((id) => uuid(id)))];
    // Authorize the whole batch before contacting Orgo; each mutation rechecks.
    for (const id of ids) {
      const member = await this.em.findOneOrFail(ScoutMember, { id });
      if (
        !this.members ||
        !(await this.members.access(this.em, user, member)).fees
      )
        throw new ForbiddenException();
    }
    const results: {
      id: string;
      state: string;
      message?: string | null;
      fees?: Awaited<ReturnType<MembersService['memberFees']>>;
    }[] = [];
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(3, ids.length) }, async () => {
        while (next < ids.length) {
          const id = ids[next++];
          await RequestContext.create(this.em.fork(), async () => {
            try {
              const result = await this.refreshMemberNational(user, id);
              const fees = await this.members!.memberFees(user, id);
              results.push({ id, ...result, fees });
            } catch {
              results.push({
                id,
                state: 'failed',
                message:
                  'Verificarea în Orgo nu este disponibilă. Se păstrează situația salvată.',
              });
            }
          });
        }
      }),
    );
    return { results };
  }

  // Small-center financial mutations share a database lock across API replicas.
  // Never hold it while making an external network call.
  private mutate<T>(work: (em: EntityManager) => Promise<T>) {
    return this.em.transactional(async (em) => {
      await em.execute('select pg_advisory_xact_lock(9212026)');
      return work(em);
    });
  }

  private audit(
    em: EntityManager,
    actorId: number | undefined,
    action: string,
    id: string,
    metadata: Record<string, unknown> = {},
  ) {
    em.persist(
      em.create(AuditEntry, {
        actorId,
        action: `membership.${action}`,
        entityType: 'membership',
        entityId: id,
        metadata: { ...metadata, ...operationContext.getStore() },
      }),
    );
  }

  private async ensureCurrentPeriod(now = new Date()) {
    const expected = membershipPeriodFor(now);
    const existing = await this.em.findOne(Period, {
      startsOn: expected.startsOn,
      endsOn: expected.endsOn,
    });
    if (existing?.active) {
      return this.mutate(async (em) => {
        await this.publishCurrentPrices(em, await this.paymentSettings(em));
        return em.findOneOrFail(Period, { id: existing.id });
      });
    }

    return this.mutate(async (em) => {
      let period = await em.findOne(Period, {
        startsOn: expected.startsOn,
        endsOn: expected.endsOn,
      });
      if (!period) {
        const periods = await em.find(Period, {});
        const source = periods.sort((a, b) =>
          b.startsOn.localeCompare(a.startsOn),
        )[0];
        period = em.create(Period, {
          ...expected,
          prices: this.adjustPrices(
            structuredClone(source?.prices ?? BASELINE_PLANS),
            await this.paymentSettings(em),
          ),
          active: false,
        });
        em.persist(period);
        this.audit(em, undefined, 'period.created_automatically', period.id, {
          startsOn: expected.startsOn,
          endsOn: expected.endsOn,
          pricesCopiedFromPeriodId: source?.id ?? null,
        });
      }
      for (const active of await em.find(Period, { active: true }))
        if (active.id !== period.id) active.active = false;
      period.active = true;
      await this.publishCurrentPrices(em, await this.paymentSettings(em));
      this.audit(em, undefined, 'period.activated_automatically', period.id);
      await em.flush();
      return period;
    });
  }

  async catalog(now = new Date()) {
    const period = await this.ensureCurrentPeriod(now);
    const settings = await this.paymentSettings();
    const activeProvider = settings.activeProvider as PaymentProviderName;
    const activeEnvironment = settings.activeEnvironment;
    const summary = await this.providerSummary(
      activeProvider,
      activeEnvironment,
    );
    const active = summary.providers.find(
      (item) =>
        item.id === activeProvider && item.environment === activeEnvironment,
    );
    return {
      period,
      cardEnabled: Boolean(active?.ready),
      environment: activeEnvironment,
      activeProvider,
    };
  }

  private async balance(em: EntityManager, obligationId: string) {
    const allocations = await em.find(Allocation, {
      obligationId,
      reversed: false,
    });
    const obligation = await em.findOne(Obligation, { id: obligationId });
    return (
      allocations.reduce((sum, item) => sum + item.amountBani, 0) +
      (obligation?.nationalDirectBani ?? 0)
    );
  }

  private async paidPredecessor(em: EntityManager, row: Obligation) {
    const active = await em.findOne(ScoutMember, { orgoId: row.orgoUserId });
    if (!active || active.status !== 'active') return false;
    const matches = await em.find(ScoutMember, {
      status: { $ne: 'active' },
      orgoId: { $ne: null },
      structureId: active.structureId,
      $or: [
        { unitId: active.unitId },
        ...(active.birthDate ? [{ birthDate: active.birthDate }] : []),
      ],
    });
    const ids = matches
      .filter((old) => identityEvidence(old, active).compatible)
      .map((old) => old.orgoId!);
    if (!ids.length) return false;
    for (const old of await em.find(Obligation, {
      periodId: row.periodId,
      orgoUserId: { $in: ids },
    }))
      if ((await this.balance(em, old.id)) > 0) return true;
    return false;
  }

  private async rosterPreviewFor(period: Period, members: OrgoRosterMember[]) {
    const obligations = await this.em.find(Obligation, {
      periodId: period.id,
    });
    const existing = new Map(
      obligations.map((item) => [item.orgoUserId, item]),
    );
    const eligible = members.filter((member) => member.eligible && member.plan);
    return {
      period: {
        id: period.id,
        name: period.name,
        startsOn: period.startsOn,
        endsOn: period.endsOn,
      },
      members: eligible.map((member) => ({
        orgoUserId: member.orgoUserId,
        cardId: member.cardId,
        memberName: member.memberName,
        plan: member.plan,
        totalBani: period.prices[member.plan!].totalBani,
        action: existing.has(member.orgoUserId) ? 'verify' : 'add',
      })),
      issues: members
        .filter((member) => !member.eligible)
        .map((member) => ({
          orgoUserId: member.orgoUserId,
          memberName: member.memberName,
          reason: member.issue,
        })),
      existingCount: obligations.length,
      newCount: eligible.filter((member) => !existing.has(member.orgoUserId))
        .length,
    };
  }

  async rosterPreview(user: CurrentUser) {
    this.staff(user);
    const period = await this.ensureCurrentPeriod();
    const members = await this.orgoRoster.members(user.id);
    return this.rosterPreviewFor(period, members);
  }

  private async beginRosterSync(
    user: CurrentUser,
    period: Period,
    mode: 'initialization' | 'manual' | 'automatic',
  ) {
    return this.mutate(async (em) => {
      if (mode === 'automatic') {
        const latest = await em.findOne(
          RosterSync,
          { periodId: period.id },
          { orderBy: { createdAt: 'desc' } },
        );
        if (latest && Date.now() - latest.createdAt.getTime() < 15 * 60 * 1000)
          return null;
      }
      const run = em.create(RosterSync, {
        periodId: period.id,
        actorId: user.id,
        mode,
        status: 'running',
        summary: {},
      });
      em.persist(run);
      await em.flush();
      return run;
    });
  }

  private async finishRosterSync(
    user: CurrentUser,
    period: Period,
    run: RosterSync,
    members: OrgoRosterMember[],
  ) {
    return this.mutate(async (em) => {
      const obligations = await em.find(Obligation, { periodId: period.id });
      if (obligations.length > 0 && members.length === 0)
        throw new ServiceUnavailableException(
          'ORGO a returnat un registru gol pentru o perioadă care are deja membri.',
        );
      const byId = new Map(obligations.map((item) => [item.orgoUserId, item]));
      const openCheckouts = await em.find(Checkout, {
        periodId: period.id,
        state: { $in: ['starting', 'pending', 'unknown'] },
      });
      const checkoutByObligation = new Map(
        openCheckouts
          .filter((item) => item.obligationId)
          .map((item) => [item.obligationId!, item]),
      );
      const seen = new Set<number>();
      const summary = { added: 0, updated: 0, review: 0, unchanged: 0 };
      const now = new Date();
      for (const source of members) {
        const member = await this.pendingFeePlan(em, source);
        seen.add(member.orgoUserId);
        if (!(await collectionAllowed(em, member.orgoUserId, period.startsOn)))
          continue;
        const obligation = byId.get(member.orgoUserId);
        if (obligation) obligation.orgoCreatedAt = member.orgoCreatedAt ?? null;
        if (!member.eligible || !member.plan) {
          if (obligation) {
            obligation.reviewState = 'orgo_review';
            obligation.reviewReason = member.issue ?? 'Date ORGO neclare.';
            obligation.orgoLastSyncedAt = now;
            const checkout = checkoutByObligation.get(obligation.id);
            if (checkout) checkout.reviewRequired = true;
            summary.review++;
          }
          continue;
        }
        const price = period.prices[member.plan];
        if (!obligation) {
          em.persist(
            em.create(Obligation, {
              periodId: period.id,
              orgoUserId: member.orgoUserId,
              orgoCreatedAt: member.orgoCreatedAt,
              cardId: member.cardId,
              memberName: member.memberName,
              plan: member.plan,
              totalBani: price.totalBani,
              nationalBani: price.nationalBani,
              verificationNote: 'Importat automat din registrul ORGO.',
              orgoLastSyncedAt: now,
              reviewState: null,
              reviewReason: null,
            }),
          );
          summary.added++;
          continue;
        }
        const paidBani = await this.balance(em, obligation.id);
        const financialChange =
          obligation.plan !== member.plan ||
          obligation.nationalBani !== price.nationalBani;
        const openCheckout = checkoutByObligation.get(obligation.id);
        const protectedTotal =
          paidBani > 0 ||
          Boolean(openCheckout) ||
          Boolean(
            await em.findOne(Allocation, { obligationId: obligation.id }),
          ) ||
          Boolean(await em.findOne(Item, { obligationId: obligation.id }));
        if (financialChange && protectedTotal) {
          obligation.reviewState = 'plan_changed_after_payment';
          obligation.reviewReason = openCheckout
            ? `Plan ORGO nou: ${member.plan}. Există o plată cu suma anterioară în curs.`
            : `Plan ORGO nou: ${member.plan}. Obligația are deja încasări.`;
          obligation.orgoLastSyncedAt = now;
          if (openCheckout) openCheckout.reviewRequired = true;
          summary.review++;
          continue;
        }
        const changed =
          obligation.plan !== member.plan ||
          obligation.memberName !== member.memberName ||
          obligation.cardId !== member.cardId;
        obligation.memberName = member.memberName;
        obligation.cardId = member.cardId;
        obligation.plan = member.plan;
        if (!protectedTotal) obligation.totalBani = price.totalBani;
        obligation.nationalBani = price.nationalBani;
        obligation.orgoLastSyncedAt = now;
        if (obligation.reviewState !== 'national_overlap') {
          obligation.reviewState = null;
          obligation.reviewReason = null;
        }
        if (changed) summary.updated++;
        else summary.unchanged++;
      }
      for (const obligation of obligations) {
        if (seen.has(obligation.orgoUserId)) continue;
        if (
          !(await collectionAllowed(em, obligation.orgoUserId, period.startsOn))
        )
          continue;
        obligation.reviewState = 'missing_from_orgo';
        obligation.reviewReason =
          'Membrul nu mai apare ca eligibil în registrul ORGO.';
        obligation.orgoLastSyncedAt = now;
        const checkout = checkoutByObligation.get(obligation.id);
        if (checkout) checkout.reviewRequired = true;
        summary.review++;
      }
      run.status = 'succeeded';
      run.summary = summary;
      run.completedAt = now;
      this.audit(em, user.id, 'roster.synchronized', run.id, {
        periodId: period.id,
        mode: run.mode,
        ...summary,
      });
      await em.flush();
      return { id: run.id, status: run.status, ...summary };
    });
  }

  private async obligationReview(
    em: EntityManager,
    obligation: Obligation,
    member: OrgoRosterMember | undefined,
    changingPlan = false,
  ) {
    const period = await em.findOneOrFail(
      Period,
      { id: obligation.periodId },
      { refresh: true },
    );
    const price =
      member?.eligible && member.plan ? period.prices[member.plan] : null;
    const allocations = await em.find(
      Allocation,
      { obligationId: obligation.id, reversed: false },
      { refresh: true },
    );
    const paidBani =
      allocations.reduce((sum, item) => sum + item.amountBani, 0) +
      (obligation.nationalDirectBani ?? 0);
    const checkouts = (
      await em.find(
        Checkout,
        { periodId: obligation.periodId },
        { refresh: true },
      )
    ).filter(
      (item) =>
        item.purpose !== 'admission' &&
        (item.obligationId === obligation.id ||
          item.identifier === String(obligation.orgoUserId) ||
          (obligation.cardId && item.identifier === obligation.cardId)),
    );
    const receipts = (
      await em.find(
        Receipt,
        { periodId: obligation.periodId },
        { refresh: true },
      )
    ).filter(
      (item) =>
        allocations.some((allocation) => allocation.receiptId === item.id) ||
        checkouts.some((checkout) => checkout.id === item.checkoutId),
    );
    const nationalItems = await em.find(
      Item,
      { obligationId: obligation.id },
      { refresh: true },
    );
    const blockers: Array<{
      target: 'orgo' | 'payments' | 'receipts' | 'transfers';
      message: string;
    }> = [];
    if (
      !changingPlan &&
      ![
        'plan_changed_after_payment',
        'orgo_review',
        'missing_from_orgo',
        'national_overlap',
      ].includes(obligation.reviewState ?? '')
    )
      blockers.push({
        target: 'orgo',
        message:
          'Această stare nu poate fi rezolvată prin confirmarea datelor ORGO.',
      });
    if (!member || !member.eligible || !member.plan || !price)
      blockers.push({
        target: 'orgo',
        message:
          member?.issue ??
          'Membrul lipsește din registrul ORGO sau nu are un plan valid. Corectează datele în ORGO, apoi reîncarcă verificarea.',
      });
    if (
      checkouts.some((item) =>
        ['starting', 'pending', 'unknown'].includes(item.state),
      )
    )
      blockers.push({
        target: 'payments',
        message:
          'Există o plată în curs sau cu rezultat necunoscut. Verifică tranzacția și finalizează ori anulează încercarea înainte de confirmare.',
      });
    if (
      receipts.some((item) => item.reviewRequired) ||
      checkouts.some((item) => item.reviewRequired && item.state !== 'failed')
    )
      blockers.push({
        target: 'receipts',
        message:
          'Există încasări sau plăți care necesită verificare financiară. Reconciliază-le înainte de confirmare.',
      });
    if (price && paidBani > price.totalBani)
      blockers.push({
        target: 'receipts',
        message:
          'Suma alocată depășește noul tarif. Rezolvă surplusul prin corectarea alocărilor sau rambursare înainte de confirmare.',
      });
    if (
      nationalItems.some(
        (item) =>
          !price ||
          item.amountBani !== price.nationalBani ||
          paidBani < price.totalBani ||
          item.orgoState === 'syncing',
      )
    )
      blockers.push({
        target: 'transfers',
        message:
          'Transferul național existent are o valoare incompatibilă, cotizația nu este integral acoperită sau sincronizarea este în curs. Verifică transferul înainte de confirmare.',
      });
    const preview = {
      obligationId: obligation.id,
      periodName: period.name,
      reviewState: obligation.reviewState,
      reviewReason: obligation.reviewReason,
      currentPlan: obligation.plan,
      currentTotalBani: obligation.totalBani,
      currentNationalBani: obligation.nationalBani,
      orgoPlan: member?.plan ?? null,
      proposedTotalBani: price?.totalBani ?? null,
      proposedNationalBani: price?.nationalBani ?? null,
      paidBani,
      remainingBani: price ? Math.max(0, price.totalBani - paidBani) : null,
      resultingState:
        price && paidBani >= price.totalBani
          ? 'paid'
          : paidBani > 0
            ? 'partial'
            : 'unpaid',
      canResolve: blockers.length === 0,
      resumesNationalReview: nationalItems.some(
        (item) => item.orgoState === 'correction_required',
      ),
      blockers,
    };
    // Compare both the displayed outcome and the records that justify it.
    const version = hash(
      JSON.stringify({
        preview,
        member,
        allocations: allocations
          .map((item) => [item.id, item.amountBani])
          .sort(),
        checkouts: checkouts
          .map((item) => [item.id, item.state, item.reviewRequired])
          .sort(),
        receipts: receipts
          .map((item) => [
            item.id,
            item.amountBani,
            item.refundedBani,
            item.reviewRequired,
          ])
          .sort(),
        nationalItems: nationalItems
          .map((item) => [item.id, item.amountBani, item.orgoState])
          .sort(),
      }),
    );
    return { ...preview, version };
  }

  private async pendingFeePlan(em: EntityManager, source: OrgoRosterMember) {
    const member = await em.findOne(ScoutMember, { orgoId: source.orgoUserId });
    if (!member) return source;
    const jobs = await em.find(
      MemberSync,
      {
        memberId: member.id,
        kind: 'fee-plan',
        state: {
          $in: [
            'pending',
            'running',
            'uncertain',
            'permission-required',
            'unsupported',
          ],
        },
      },
      { orderBy: { createdAt: 'desc' } },
    );
    const job = jobs[0];
    if (
      job &&
      typeof job.payload.plan === 'string' &&
      Object.hasOwn(BASELINE_PLANS, job.payload.plan) &&
      member.orgoProfile?.feeTenantProductPrice ===
        job.payload.feeTenantProductPrice &&
      (source.feePriceRef === job.baseline.feeTenantProductPrice ||
        source.feePriceRef === job.payload.feeTenantProductPrice)
    )
      return { ...source, plan: plan(job.payload.plan) };
    return source;
  }
  private async feePlanQuote(
    em: EntityManager,
    obligation: Obligation,
    selected: string,
    context: Awaited<ReturnType<MemberOrgoService['feePlanContext']>>,
  ) {
    const planKey = plan(selected);
    const period = await em.findOneOrFail(
      Period,
      { id: obligation.periodId },
      { refresh: true },
    );
    const preview = await this.obligationReview(
      em,
      obligation,
      {
        orgoUserId: obligation.orgoUserId,
        memberName: obligation.memberName,
        plan: planKey,
        eligible: true,
      },
      true,
    );
    const choices = context.choices.filter((choice) => choice.plan === planKey);
    const blockers = [...preview.blockers];
    if (
      (obligation.nationalDirectBani ?? 0) > (preview.proposedNationalBani ?? 0)
    )
      blockers.push({
        target: 'receipts',
        message:
          'Suma plătită direct naționalului depășește noua parte națională. Verifică dovada înainte de schimbare.',
      });
    if (!period.active)
      blockers.push({
        target: 'payments',
        message:
          'Tipul se schimbă numai pentru perioada curentă. Istoricul rămâne neschimbat.',
      });
    if (context.memberRevision === null)
      blockers.push({
        target: 'orgo',
        message:
          'Deschide Unități și membri pentru asocierea identității Orgo, apoi reîncearcă.',
      });
    if (choices.length !== 1)
      blockers.push({
        target: 'orgo',
        message:
          'Catalogul Orgo nu oferă o singură variantă curentă pentru acest tip.',
      });
    const version = hash(
      JSON.stringify({ financial: preview.version, context, planKey }),
    );
    return {
      ...preview,
      selectedPlan: planKey,
      canResolve: blockers.length === 0,
      blockers,
      version,
      reference: choices[0]?.reference ?? null,
    };
  }
  async previewFeePlan(user: CurrentUser, id: string, input: unknown) {
    this.staff(user);
    uuid(id);
    const body = record(input),
      selected = plan(body.plan);
    if (!this.memberOrgo)
      throw new ServiceUnavailableException(
        'Integrarea Orgo nu este disponibilă.',
      );
    const row = await this.em.findOneOrFail(Obligation, { id });
    const context = await this.memberOrgo.feePlanContext(row.orgoUserId);
    return this.mutate(async (em) =>
      this.feePlanQuote(
        em,
        await em.findOneOrFail(Obligation, { id }, { refresh: true }),
        selected,
        context,
      ),
    );
  }
  async changeFeePlan(user: CurrentUser, id: string, input: unknown) {
    this.staff(user);
    uuid(id);
    const body = record(input),
      selected = plan(body.plan),
      note = body.note ? text(body.note, 2000) : null,
      version = text(body.version, 100);
    if (!this.memberOrgo)
      throw new ServiceUnavailableException(
        'Integrarea Orgo nu este disponibilă.',
      );
    const row = await this.em.findOneOrFail(Obligation, { id });
    const context = await this.memberOrgo.feePlanContext(row.orgoUserId);
    return this.mutate(async (em) => {
      const obligation = await em.findOneOrFail(
        Obligation,
        { id },
        { refresh: true },
      );
      const preview = await this.feePlanQuote(
        em,
        obligation,
        selected,
        context,
      );
      if (preview.version !== version)
        throw new ConflictException(
          'Datele s-au schimbat. Reîncarcă previzualizarea.',
        );
      if (
        !preview.canResolve ||
        !preview.reference ||
        preview.proposedTotalBani === null ||
        preview.proposedNationalBani === null
      )
        throw new ConflictException(
          preview.blockers.map((item) => item.message).join(' '),
        );
      const previous = {
        plan: obligation.plan,
        totalBani: obligation.totalBani,
        nationalBani: obligation.nationalBani,
      };
      await this.memberOrgo!.queueFeePlan(
        em,
        user,
        obligation.orgoUserId,
        selected,
        preview.reference,
        context.baseline,
        context.memberRevision,
      );
      obligation.plan = selected;
      obligation.totalBani = preview.proposedTotalBani;
      obligation.nationalBani = preview.proposedNationalBani;
      obligation.reviewState = null;
      obligation.reviewReason = null;
      this.audit(em, user.id, 'obligation.plan_changed', id, {
        reason: note,
        previous,
        accepted: {
          plan: selected,
          totalBani: obligation.totalBani,
          nationalBani: obligation.nationalBani,
        },
        paidBani: preview.paidBani,
        orgoState: 'pending',
      });
      await em.flush();
      return {
        success: true,
        state: preview.resultingState,
        remainingBani: preview.remainingBani,
      };
    });
  }
  async previewObligationReview(user: CurrentUser, id: string) {
    this.staff(user);
    uuid(id);
    // ORGO calls must complete before taking the financial mutation lock.
    const members = await this.orgoRoster.members(user.id);
    return this.mutate(async (em) => {
      const obligation = await em.findOneOrFail(
        Obligation,
        { id },
        { refresh: true },
      );
      return this.obligationReview(
        em,
        obligation,
        members.find((member) => member.orgoUserId === obligation.orgoUserId),
      );
    });
  }

  async resolveObligationReview(user: CurrentUser, id: string, input: unknown) {
    this.staff(user);
    uuid(id);
    const body = record(input);
    const note = text(body.note, 2000);
    const version = text(body.version, 100);
    const members = await this.orgoRoster.members(user.id);
    return this.mutate(async (em) => {
      const obligation = await em.findOneOrFail(
        Obligation,
        { id },
        { refresh: true },
      );
      const member = members.find(
        (item) => item.orgoUserId === obligation.orgoUserId,
      );
      const preview = await this.obligationReview(em, obligation, member);
      if (preview.version !== version)
        throw new ConflictException(
          'Datele s-au schimbat. Reîncarcă verificarea și confirmă noile valori.',
        );
      if (
        !preview.canResolve ||
        !member?.eligible ||
        !member.plan ||
        preview.proposedTotalBani === null ||
        preview.proposedNationalBani === null
      )
        throw new ConflictException(
          preview.blockers.map((item) => item.message).join(' '),
        );
      const previous = {
        plan: obligation.plan,
        totalBani: obligation.totalBani,
        nationalBani: obligation.nationalBani,
        reviewState: obligation.reviewState,
        reviewReason: obligation.reviewReason,
      };
      obligation.plan = member.plan;
      obligation.totalBani = preview.proposedTotalBani;
      obligation.nationalBani = preview.proposedNationalBani;
      obligation.memberName = member.memberName;
      obligation.cardId = member.cardId ?? null;
      obligation.orgoCreatedAt = member.orgoCreatedAt ?? null;
      obligation.orgoLastSyncedAt = new Date();
      obligation.reviewState = null;
      obligation.reviewReason = null;
      // Closed, unpaid attempts can carry the flag set by the roster sync.
      const closed = await em.find(Checkout, {
        obligationId: id,
        state: 'failed',
        reviewRequired: true,
      });
      for (const checkout of closed) checkout.reviewRequired = false;
      const correctedItems = await em.find(Item, {
        obligationId: id,
        orgoState: 'correction_required',
      });
      for (const item of correctedItems) {
        // Re-read ORGO without creating a second national payment.
        item.orgoState = 'pending_approval';
        item.orgoActorId = user.id;
        item.orgoError = null;
      }
      this.audit(em, user.id, 'obligation.review_resolved', id, {
        reason: note,
        previous,
        accepted: {
          plan: obligation.plan,
          totalBani: obligation.totalBani,
          nationalBani: obligation.nationalBani,
        },
        paidBani: preview.paidBani,
        resultingState: preview.resultingState,
        nationalItemsRechecked: correctedItems.map((item) => item.id),
      });
      await em.flush();
      return {
        success: true,
        state: preview.resultingState,
        remainingBani: preview.remainingBani,
      };
    });
  }

  private async failRosterSync(
    user: CurrentUser,
    period: Period,
    run: RosterSync,
    error: unknown,
  ) {
    const message =
      error instanceof Error ? error.message : 'Sincronizarea ORGO a eșuat.';
    await this.mutate(async (em) => {
      const stored = await em.findOneOrFail(RosterSync, { id: run.id });
      stored.status = 'failed';
      stored.error = message;
      stored.completedAt = new Date();
      this.audit(em, user.id, 'roster.synchronization_failed', stored.id, {
        periodId: period.id,
        mode: stored.mode,
      });
      await em.flush();
    });
  }

  async synchronizeRoster(
    user: CurrentUser,
    mode: 'initialization' | 'manual' | 'automatic',
  ) {
    this.staff(user);
    const period = await this.ensureCurrentPeriod();
    const initialized = await this.em.findOne(RosterSync, {
      periodId: period.id,
      mode: 'initialization',
      status: 'succeeded',
    });
    if (mode === 'initialization' && initialized)
      throw new ConflictException(
        'Perioada a fost deja inițializată. Folosește sincronizarea ORGO.',
      );
    if (mode !== 'initialization' && !initialized)
      throw new ConflictException(
        'Previzualizează și confirmă inițializarea perioadei înainte de sincronizare.',
      );
    const run = await this.beginRosterSync(user, period, mode);
    if (!run) return null;
    try {
      const members = await this.orgoRoster.members(user.id);
      const result = await this.finishRosterSync(user, period, run, members);
      const obligations = await this.em.find(Obligation, {
        periodId: period.id,
      });
      for (const obligation of (await this.orgoRoster.nationalReady(
        user.id,
        true,
      ))
        ? obligations
        : []) {
        try {
          await this.refreshNational(user, { obligationId: obligation.id });
        } catch {
          // Preserve the ledger on unavailable or uncertain Orgo responses.
        }
      }
      return result;
    } catch (error) {
      await this.failRosterSync(user, period, run, error);
      throw error;
    }
  }

  scheduleAutomaticRosterSync(user: CurrentUser) {
    void (async () => {
      const period = await this.ensureCurrentPeriod();
      const initialized = await this.em.findOne(RosterSync, {
        periodId: period.id,
        mode: 'initialization',
        status: 'succeeded',
      });
      if (!initialized) return;
      await this.synchronizeRoster(user, 'automatic');
    })().catch(() => undefined);
  }

  private findObligationByIdentifier(
    em: EntityManager,
    periodId: string,
    entered: ReturnType<typeof identifier>,
  ) {
    return entered.kind === 'orgo_id'
      ? em.findOne(Obligation, {
          periodId,
          orgoUserId: Number(entered.value),
        })
      : em.findOne(Obligation, { periodId, cardId: entered.value });
  }

  // Resolve lifetime admission evidence by canonical ORGO identity, across periods.
  private async admissionState(em: EntityManager, orgoUserId: number) {
    return admissionEvidence(em, orgoUserId);
  }

  private async admissionRemaining(
    em: EntityManager,
    orgoUserId: number,
    name: string,
  ) {
    const state = await admissionEvidence(em, orgoUserId);
    return Math.max(
      0,
      (state.expectedBani ?? (await admissionTariff(em, orgoUserId, name))) -
        state.receivedBani,
    );
  }

  private async admissionCandidates(obligations: Obligation[]) {
    const [members, allocations, attempts, receipts] = await Promise.all([
      this.em.find(ScoutMember, { orgoId: { $ne: null } }),
      this.em.find(AdmissionAllocation, { reversed: false }),
      this.em.find(Checkout, { purpose: 'admission' }),
      this.em.find(Receipt, {}),
    ]);
    return this.buildAdmissionCandidates(
      obligations,
      members,
      allocations,
      attempts,
      receipts,
    );
  }

  private buildAdmissionCandidates(
    obligations: Obligation[],
    members: Pick<
      ScoutMember,
      'orgoId' | 'name' | 'status' | 'structureId' | 'structureConfirmed'
    >[],
    allocations: AdmissionAllocation[],
    attempts: Checkout[],
    receipts: Receipt[],
  ) {
    const candidates = new Map<number, string>();
    for (const o of obligations) candidates.set(o.orgoUserId, o.memberName);
    for (const m of members) if (m.orgoId) candidates.set(m.orgoId, m.name);
    return [...candidates].map(([orgoUserId, name]) => {
      const ids = new Set(
        obligations.filter((o) => o.orgoUserId === orgoUserId).map((o) => o.id),
      );
      const state = resolveAdmissionEvidence(
        attempts.filter((a) => a.obligationId && ids.has(a.obligationId)),
        allocations.filter((a) => a.orgoUserId === orgoUserId),
        receipts,
      );
      const member = members.find((m) => m.orgoId === orgoUserId);
      return {
        orgoUserId,
        name,
        structureId: member?.structureId ?? null,
        status: member?.status ?? null,
        blocked: state.blocked,
        inactive: isImportedInactive(member ?? { status: 'active' }),
        paid: state.paid,
        receivedBani: state.receivedBani,
        expectedBani: state.expectedBani ?? memberAdmissionTariff(member, name),
      };
    });
  }

  async allocateAdmission(user: CurrentUser, input: unknown) {
    this.staff(user);
    return this.mutate((em) => this.allocateAdmissionWithin(em, user, input));
  }

  private async allocateAdmissionWithin(
    em: EntityManager,
    user: CurrentUser,
    input: unknown,
  ) {
    const b = record(input),
      receiptId = uuid(b.receiptId),
      amountBani = bani(b.amountBani),
      note = text(b.note, 2000);
    const orgoUserId = Number(b.orgoUserId);
    if (!Number.isSafeInteger(orgoUserId) || orgoUserId <= 0)
      throw new BadRequestException('Identitate Orgo invalidă.');
    const member = await em.findOne(ScoutMember, { orgoId: orgoUserId });
    const obligations = await em.find(Obligation, { orgoUserId });
    if (!member && !obligations.length)
      throw new BadRequestException(
        'Asociază mai întâi identitatea membrului cu Orgo.',
      );
    const receipt = await em.findOneOrFail(Receipt, { id: receiptId });
    if (receipt.checkoutId || !['bank', 'cash'].includes(receipt.method))
      throw new BadRequestException(
        'Selectează o încasare bancară sau numerar.',
      );
    if (
      (await receiptAllocated(em, receiptId)) + amountBani >
      receipt.amountBani - receipt.refundedBani
    )
      throw new BadRequestException('Alocarea depășește suma încasată.');
    const state = await admissionEvidence(em, orgoUserId);
    if (state.paid)
      throw new ConflictException('Adeziunea este deja achitată.');
    const tariff = await admissionTariff(
      em,
      orgoUserId,
      member?.name ?? obligations[0].memberName,
    );
    const expectedBani =
      b.expectedBani === undefined
        ? (state.expectedBani ?? tariff)
        : bani(b.expectedBani);
    if (state.expectedBani !== null && expectedBani !== state.expectedBani)
      throw new ConflictException(
        'Tariful este deja stabilit de încasările existente.',
      );
    if (expectedBani !== tariff && !note.trim())
      throw new BadRequestException('Explică tariful istoric în observații.');
    if (state.receivedBani + amountBani > expectedBani)
      throw new BadRequestException(
        'Suma depășește adeziunea rămasă. Excedentul rămâne nealocat.',
      );
    const allocation = em.create(AdmissionAllocation, {
      receiptId,
      orgoUserId,
      amountBani,
      expectedBani,
      actorId: user.id,
      note,
    });
    em.persist(allocation);
    receipt.reviewRequired = false;
    await em.flush();
    for (const o of obligations)
      for (const c of await em.find(Checkout, {
        obligationId: o.id,
        purpose: 'admission',
        state: { $in: ['starting', 'pending', 'unknown'] },
      }))
        c.reviewRequired = true;
    this.audit(em, user.id, 'admission.allocated', allocation.id, {
      beforeBani: state.receivedBani,
      afterBani: state.receivedBani + amountBani,
      receiptId,
      orgoUserId,
      amountBani,
      expectedBani,
    });
    return allocation;
  }

  async reverseAdmission(user: CurrentUser, id: string, input: unknown) {
    this.staff(user);
    uuid(id);
    const note = text(record(input).note, 2000);
    if (!note.trim())
      throw new BadRequestException('Explică motivul corecției.');
    return this.mutate(async (em) => {
      const allocation = await em.findOneOrFail(AdmissionAllocation, { id });
      if (allocation.reversed)
        throw new ConflictException('Alocare deja anulată.');
      allocation.reversed = true;
      this.audit(em, user.id, 'admission.reversed', id, { reason: note });
      return { success: true };
    });
  }

  private requireNewMember(obligation: Obligation) {
    if (!obligation.orgoCreatedAt)
      throw new ConflictException(
        'Data creării contului ORGO lipsește. Contactează responsabilul financiar pentru sincronizare și verificarea adeziunii.',
      );
    if (!isNewOrgoMember(obligation.orgoCreatedAt))
      throw new ConflictException(
        'Adeziunea online este disponibilă pentru conturile ORGO create în ultimele 6 luni.',
      );
  }

  private paymentPurpose(value: unknown) {
    if (value === undefined || value === 'membership') return 'membership';
    if (value === 'admission') return 'admission';
    throw new BadRequestException('Tip de plată invalid.');
  }

  async guestLookup(input: unknown) {
    const body = record(input);
    const purpose = this.paymentPurpose(body.purpose);
    const entered = identifier(body.identifier);
    const period = await this.ensureCurrentPeriod();
    let obligation = await this.findObligationByIdentifier(
      this.em,
      period.id,
      entered,
    );
    if (
      (!obligation ||
        !(await collectionAllowed(
          this.em,
          obligation.orgoUserId,
          period.startsOn,
        ))) &&
      this.memberOrgo
    ) {
      await this.refreshPaymentIdentity(entered, period.id);
      obligation = await this.findObligationByIdentifier(
        this.em,
        period.id,
        entered,
      );
    }
    if (!obligation)
      throw new NotFoundException(
        'ID-ul nu corespunde unui membru eligibil din Centrul Local Cluj.',
      );
    if (purpose === 'membership') {
      await this.verifyNationalCredit(obligation.id, undefined, true);
      obligation = await this.em.findOneOrFail(
        Obligation,
        { id: obligation.id },
        { refresh: true },
      );
    }
    if (
      !(await collectionAllowed(
        this.em,
        obligation.orgoUserId,
        period.startsOn,
      ))
    )
      throw new NotFoundException(
        'Membrul nu este eligibil pentru plată în această perioadă.',
      );
    if (
      obligation.reviewState ||
      (purpose === 'membership' &&
        (await this.paidPredecessor(this.em, obligation)))
    )
      throw new NotFoundException(
        'Cotizația acestui membru necesită verificare înainte de plată.',
      );
    const paidBani = await this.balance(this.em, obligation.id);
    const admission =
      purpose === 'admission'
        ? await this.admissionState(this.em, obligation.orgoUserId)
        : null;
    const contributionBani = admission
      ? admission.paid
        ? 0
        : Math.max(
            0,
            (admission.expectedBani ??
              (await admissionTariff(
                this.em,
                obligation.orgoUserId,
                obligation.memberName,
              ))) - admission.receivedBani,
          )
      : Math.max(0, obligation.totalBani - paidBani);
    if (purpose === 'admission' && !admission?.paid)
      this.requireNewMember(obligation);
    const displayName = beneficiaryDisplayName(obligation.memberName);
    return {
      identifier: entered.value,
      displayName,
      affiliation: 'Centrul Local Cluj',
      amountBani: contributionBani,
      paid: admission ? admission.paid : paidBani >= obligation.totalBani,
    };
  }

  private async refreshPaymentIdentity(
    entered: ReturnType<typeof identifier>,
    periodId: string,
  ) {
    if (!this.memberOrgo) return;
    // All network requests finish before taking any financial/member advisory lock.
    const member = await this.memberOrgo.verifyIdentity(entered.value);
    // Local access is an operational approval, not a transfer of annual fees to Cluj.
    if (!member?.orgoId || member.localAccessEnabled) return;
    const raw = await this.memberOrgo.serverRequest(
      '/api/v1/users/' + member.orgoId,
    );
    const source = parseOrgoRoster(
      { 'hydra:member': [raw] },
      '',
      Number((raw.localCenter as { id?: number })?.id),
    )[0];
    if (!source?.eligible || !source.plan) return;
    await this.mutate(async (em) => {
      const period = await em.findOneOrFail(Period, { id: periodId });
      const initialized = await em.findOne(RosterSync, {
        periodId,
        mode: 'initialization',
        status: 'succeeded',
      });
      if (
        !initialized ||
        !(await collectionAllowed(em, source.orgoUserId, period.startsOn))
      )
        return;
      const row = await em.findOne(Obligation, {
        periodId,
        orgoUserId: source.orgoUserId,
      });
      const price = period.prices[source.plan!];
      if (!price) return;
      if (!row)
        em.create(Obligation, {
          periodId,
          orgoUserId: source.orgoUserId,
          memberName: source.memberName,
          cardId: source.cardId,
          orgoCreatedAt: source.orgoCreatedAt,
          plan: source.plan!,
          totalBani: price.totalBani,
          nationalBani: price.nationalBani,
          orgoLastSyncedAt: new Date(),
          verificationNote: 'Identitate și tarif verificate punctual în Orgo.',
        });
      // Existing prices, receipts, allocations and review flags require the existing finance workflow.
    });
  }

  async mine(user: CurrentUser): Promise<
    Array<{
      id: string;
      periodId: string;
      orgoUserId: number;
      memberName: string;
      plan: string;
      totalBani: number;
      nationalBani: number;
      paidBani: number;
      admissionPaid: boolean;
      admissionAmountBani: number;
      admissionEligible: boolean;
      reviewState: string | null;
      reviewReason: string | null;
    }>
  > {
    const orgoUserId = user.orgoConnection?.orgoUserId;
    if (!orgoUserId) return [];
    const currentPeriod = await this.ensureCurrentPeriod();
    const lookupKey = String(orgoUserId);
    if (lookupKey && this.memberOrgo) {
      const key = identifier(lookupKey);
      const current = await this.findObligationByIdentifier(
        this.em,
        currentPeriod.id,
        key,
      );
      if (
        !current ||
        !(await collectionAllowed(
          this.em,
          current.orgoUserId,
          currentPeriod.startsOn,
        ))
      )
        await this.refreshPaymentIdentity(key, currentPeriod.id);
    }
    const obligations = await this.em.find(Obligation, { orgoUserId });
    const currentObligation = obligations.find(
      (o) => o.periodId === currentPeriod.id,
    );
    if (
      currentObligation &&
      (await collectionAllowed(this.em, orgoUserId, currentPeriod.startsOn))
    ) {
      await this.verifyNationalCredit(currentObligation.id, user, true);
      await this.em.findOneOrFail(
        Obligation,
        { id: currentObligation.id },
        { refresh: true },
      );
    }
    const eligible: Obligation[] = [];
    for (const obligation of obligations) {
      const period = await this.em.findOne(Period, { id: obligation.periodId });
      if (
        period &&
        (await collectionAllowed(this.em, orgoUserId, period.startsOn))
      )
        eligible.push(obligation);
    }
    return Promise.all(
      eligible.map(async (item) => {
        const paidBani = await this.balance(this.em, item.id);
        const admission = await this.admissionState(this.em, item.orgoUserId);
        return {
          id: String(item.id),
          periodId: item.periodId,
          orgoUserId: item.orgoUserId,
          memberName: item.memberName,
          plan: item.plan,
          totalBani: item.totalBani,
          nationalBani: item.nationalBani,
          paidBani,
          admissionEligible: isNewOrgoMember(item.orgoCreatedAt),
          admissionPaid: admission.paid,
          admissionAmountBani:
            admission.paidAmountBani ??
            Math.max(
              0,
              (admission.expectedBani ??
                (await admissionTariff(
                  this.em,
                  item.orgoUserId,
                  item.memberName,
                ))) - admission.receivedBani,
            ),
          reviewState: item.reviewState ?? null,
          reviewReason: item.reviewReason ?? null,
        };
      }),
    );
  }

  private async feeRoster(
    em: EntityManager,
    obligations: Obligation[],
    periods: Period[],
  ) {
    const members = obligations.length
      ? await em.find(
          ScoutMember,
          {
            orgoId: { $in: [...new Set(obligations.map((o) => o.orgoUserId))] },
          },
          {
            fields: [
              'id',
              'orgoId',
              'structureId',
              'unitId',
              'status',
              'feeResumePeriod',
            ],
          },
        )
      : [];
    const families = members.length
      ? await em.find(MemberFamilyLink, {
          memberId: { $in: members.map((m) => m.id) },
        })
      : [];
    const byOrgo = new Map(members.map((m) => [m.orgoId, m]));
    const byMember = new Map(families.map((link) => [link.memberId, link]));
    const starts = new Map(periods.map((p) => [p.id, p.startsOn]));
    return {
      members,
      byOrgo,
      enabled(o: Obligation) {
        const member = byOrgo.get(o.orgoUserId);
        return collectionAllowedFor(
          member,
          member && byMember.get(member.id),
          starts.get(o.periodId) ?? '',
        );
      },
    };
  }

  async dashboard(user: CurrentUser): Promise<{
    periods: Period[];
    payouts: Payout[];
    obligations: Array<
      Obligation & {
        collectionEnabled: boolean;
        structureId: string | null;
        unitName: string | null;
      }
    >;
    receipts: Receipt[];
    allocations: Allocation[];
    admissionAllocations: AdmissionAllocation[];
    admissionMembers: {
      orgoUserId: number;
      name: string;
      expectedBani: number;
      inactive: boolean;
      paid: boolean;
      receivedBani: number;
    }[];
    batches: Batch[];
    nationalItems: Item[];
    checkouts: Array<
      Pick<
        Checkout,
        | 'id'
        | 'identifier'
        | 'purpose'
        | 'identifierKind'
        | 'periodId'
        | 'plan'
        | 'amountBani'
        | 'provider'
        | 'state'
        | 'reviewRequired'
        | 'createdAt'
        | 'obligationId'
        | 'providerId'
        | 'environment'
      >
    >;
    cardEnabled: boolean;
    paymentConfiguration: Awaited<
      ReturnType<MembershipService['providerSummary']>
    >;
    orgoIntegration: string;
    rosterSync: RosterSync | null;
    rosterInitialized: boolean;
  }> {
    this.staff(user);
    const currentPeriod = await this.ensureCurrentPeriod();
    const [
      periods,
      obligations,
      receipts,
      allocations,
      batches,
      nationalItems,
      checkouts,
      rosterSyncs,
    ] = await Promise.all([
      this.em.find(Period, {}, { orderBy: { createdAt: 'desc' } }),
      this.em.find(Obligation, {}, { orderBy: { memberName: 'asc' } }),
      this.em.find(Receipt, {}, { orderBy: { createdAt: 'desc' } }),
      this.em.find(Allocation, {}),
      this.em.find(Batch, {}),
      this.em.find(Item, {}),
      this.em.find(
        Checkout,
        {},
        {
          fields: [
            'id',
            'obligationId',
            'providerId',
            'environment',
            'identifier',
            'purpose',
            'identifierKind',
            'periodId',
            'plan',
            'amountBani',
            'provider',
            'state',
            'reviewRequired',
            'createdAt',
          ],
        },
      ),
      this.em.find(
        RosterSync,
        { periodId: currentPeriod.id },
        { orderBy: { createdAt: 'desc' }, limit: 1 },
      ),
    ]);
    const settings = await this.paymentSettings();
    const paymentConfiguration = await this.providerSummary(
      settings.activeProvider as PaymentProviderName,
      settings.activeEnvironment,
    );
    const active = paymentConfiguration.providers.find(
      (item) =>
        item.id === paymentConfiguration.activeProvider &&
        item.environment === paymentConfiguration.activeEnvironment,
    );
    const roster = await this.feeRoster(this.em, obligations, periods);
    const feeMembers = roster.members;
    const unitIds = [
      ...new Set(feeMembers.flatMap((m) => (m.unitId ? [m.unitId] : []))),
    ];
    const units = unitIds.length
      ? await this.em.find(
          ScoutUnit,
          { id: { $in: unitIds } },
          { fields: ['id', 'name', 'structureId'] },
        )
      : [];
    const byUnit = new Map(units.map((unit) => [unit.id, unit]));
    const feeOperations = feeMembers.length
      ? await this.em.find(
          MemberSync,
          { kind: 'fee-plan', memberId: { $in: feeMembers.map((m) => m.id) } },
          { orderBy: { createdAt: 'desc' } },
        )
      : [];
    return {
      payouts: await this.em.find(
        Payout,
        {},
        { orderBy: { createdAt: 'desc' } },
      ),
      periods,
      obligations: obligations.map((o) => {
        const member = roster.byOrgo.get(o.orgoUserId);
        const unit = member?.unitId ? byUnit.get(member.unitId) : undefined;
        return {
          ...o,
          structureId: member?.structureId ?? null,
          unitName:
            unit && unit.structureId === member?.structureId ? unit.name : null,
          feePlanSyncState:
            feeOperations.find((job) => job.memberId === member?.id)?.state ??
            null,
          collectionEnabled: roster.enabled(o),
        };
      }),
      receipts,
      admissionAllocations: await this.em.find(AdmissionAllocation, {}),
      admissionMembers: await this.admissionCandidates(obligations),
      allocations,
      batches,
      nationalItems,
      checkouts: checkouts.map((c) => ({
        id: c.id,
        obligationId: c.obligationId,
        providerId: c.providerId,
        environment: c.environment,
        identifier: c.identifier,
        identifierKind: c.identifierKind,
        purpose: c.purpose,
        periodId: c.periodId,
        plan: c.plan,
        amountBani: c.amountBani,
        provider: c.provider,
        state: c.state,
        reviewRequired: c.reviewRequired,
        createdAt: c.createdAt,
      })),
      cardEnabled: Boolean(active?.ready),
      paymentConfiguration,
      orgoIntegration: (await this.orgoRoster.nationalReady(user.id))
        ? 'configured'
        : 'awaiting_access',
      rosterSync: rosterSyncs[0] ?? null,
      rosterInitialized: Boolean(
        await this.em.findOne(RosterSync, {
          periodId: currentPeriod.id,
          mode: 'initialization',
          status: 'succeeded',
        }),
      ),
    };
  }

  async selectPaymentProvider(user: CurrentUser, input: unknown) {
    this.staff(user);
    const body = record(input);
    const provider = body.provider;
    if (provider !== 'netopia' && provider !== 'stripe')
      throw new BadRequestException('Procesator de plată invalid.');
    let environment: 'sandbox' | 'test' | 'live';
    if (provider === 'netopia') {
      if (body.environment !== 'sandbox' && body.environment !== 'live')
        throw new BadRequestException('Mediu de plată invalid.');
      environment = body.environment;
    } else {
      if (body.environment !== 'test' && body.environment !== 'live')
        throw new BadRequestException('Mediu de plată invalid.');
      environment = body.environment;
    }
    const configured = (await this.paymentConfigurations.summaries()).find(
      (item) => item.id === provider && item.environment === environment,
    )?.ready;
    if (!this.paymentConfigurations.vaultReady() || !configured)
      throw new ConflictException(
        `${provider === 'stripe' ? 'Stripe' : 'NETOPIA'} ${environment === 'live' ? 'Producție' : environment === 'test' ? 'Test' : 'Sandbox'} nu poate fi selectat până când toate secretele și URL-urile necesare sunt configurate.`,
      );
    return this.mutate(async (em) => {
      const settings = await this.paymentSettings(em);
      settings.activeProvider = provider;
      settings.activeEnvironment = environment;
      settings.updatedBy = user.id;
      em.persist(settings);
      this.audit(em, user.id, 'provider.selected', settings.id, {
        provider,
        environment,
      });
      await this.publishCurrentPrices(em, settings);
      return this.providerSummary(provider, environment, em);
    });
  }

  async configurePaymentProvider(user: CurrentUser, input: unknown) {
    this.staff(user);
    const body = record(input);
    const provider = body.provider;
    if (provider !== 'netopia' && provider !== 'stripe')
      throw new BadRequestException('Procesator de plată invalid.');
    const configuration = this.paymentConfigurations.parse(provider, body);
    const encrypted = await this.paymentConfigurations.encrypt(configuration);
    return this.mutate(async (em) => {
      const previous = await em.find(ProviderConfig, {
        provider,
        environment: configuration.environment,
        active: true,
      });
      for (const row of previous) row.active = false;
      await em.flush();
      const revision = em.create(ProviderConfig, {
        provider,
        active: true,
        environment: configuration.environment,
        encryptedConfiguration: encrypted.ciphertext,
        secretHint: encrypted.secretHint,
        updatedBy: user.id,
      });
      em.persist(revision);
      this.audit(em, user.id, 'provider.configured', revision.id, {
        provider,
        environment: configuration.environment,
      });
      const settings = await this.paymentSettings(em);
      await em.flush();
      return this.providerSummary(
        settings.activeProvider as PaymentProviderName,
        settings.activeEnvironment,
        em,
      );
    });
  }

  async configureProcessingFee(user: CurrentUser, input: unknown) {
    this.staff(user);
    const body = record(input);
    const provider = body.provider;
    if (provider !== 'netopia' && provider !== 'stripe')
      throw new BadRequestException('Procesator de plată invalid.');
    const percentageBasisPoints = body.percentageBasisPoints;
    const fixedBani = body.fixedBani;
    cardPaymentAmount(1, Number(percentageBasisPoints), Number(fixedBani));
    if (
      typeof percentageBasisPoints !== 'number' ||
      typeof fixedBani !== 'number'
    )
      throw new BadRequestException('Comision invalid.');
    return this.mutate(async (em) => {
      const settings = await this.paymentSettings(em);
      settings.processingFees = {
        ...settings.processingFees,
        [provider]: { percentageBasisPoints, fixedBani },
      };
      settings.updatedBy = user.id;
      em.persist(settings);
      this.audit(em, user.id, 'processing_fee.configured', settings.id, {
        provider,
        percentageBasisPoints,
        fixedBani,
      });
      await this.publishCurrentPrices(em, settings);
      await em.flush();
      return this.providerSummary(
        settings.activeProvider as PaymentProviderName,
        settings.activeEnvironment,
        em,
      );
    });
  }

  async createPeriod(user: CurrentUser, input: unknown) {
    this.staff(user);
    const body = record(input);
    const startsOn = date(body.startsOn),
      endsOn = date(body.endsOn);
    if (startsOn > endsOn) throw new BadRequestException('Perioadă invalidă.');
    const prices: Prices = structuredClone(BASELINE_PLANS);
    const totals = body.totals === undefined ? {} : record(body.totals);
    for (const key of Object.keys(prices) as Array<keyof Prices>) {
      if (totals[key] !== undefined) prices[key].totalBani = bani(totals[key]);
      if (prices[key].totalBani < prices[key].nationalBani)
        throw new BadRequestException(
          'Totalul nu poate fi sub partea națională.',
        );
    }
    return this.mutate(async (em) => {
      const adjustedPrices = this.adjustPrices(
        prices,
        await this.paymentSettings(em),
      );
      const period = em.create(Period, {
        name: text(body.name, 100),
        startsOn,
        endsOn,
        prices: adjustedPrices,
        active: false,
      });
      em.persist(period);
      await em.flush();
      this.audit(em, user.id, 'period.created', period.id);
      return period;
    });
  }

  async activatePeriod(user: CurrentUser, id: string) {
    this.staff(user);
    uuid(id);
    return this.mutate(async (em) => {
      const period = await em.findOneOrFail(Period, { id });
      for (const active of await em.find(Period, { active: true }))
        active.active = false;
      await em.flush();
      period.active = true;
      await this.publishCurrentPrices(em, await this.paymentSettings(em));
      this.audit(em, user.id, 'period.published', id);
      return period;
    });
  }

  async createObligation(user: CurrentUser, input: unknown) {
    this.staff(user);
    const body = record(input),
      periodId = uuid(body.periodId),
      planKey = plan(body.plan);
    const orgo = identifier(body.orgoUserId);
    if (orgo.kind !== 'orgo_id' || Number(orgo.value) > 2147483647)
      throw new BadRequestException('ID ORGO numeric necesar.');
    const card = body.cardId ? identifier(body.cardId) : undefined;
    if (card && card.kind !== 'card_id')
      throw new BadRequestException('ID Card invalid.');
    return this.mutate(async (em) => {
      const period = await em.findOneOrFail(Period, { id: periodId });
      if (
        await em.findOne(Obligation, {
          periodId,
          orgoUserId: Number(orgo.value),
        })
      )
        throw new ConflictException('Cotizația există deja.');
      if (
        card &&
        (await em.findOne(Obligation, { periodId, cardId: card.value }))
      )
        throw new ConflictException('ID Card deja asociat.');
      const value = period.prices[planKey];
      const obligation = em.create(Obligation, {
        periodId,
        orgoUserId: Number(orgo.value),
        cardId: card?.value,
        memberName: text(body.memberName, 200),
        plan: planKey,
        totalBani: value.totalBani,
        nationalBani: value.nationalBani,
        verificationNote: text(body.verificationNote, 2000),
      });
      em.persist(obligation);
      await em.flush();
      this.audit(em, user.id, 'obligation.verified', obligation.id, {
        periodId,
      });
      return obligation;
    });
  }

  async directNational(user: CurrentUser, input: unknown) {
    this.staff(user);
    const b = record(input),
      obligationId = uuid(b.obligationId);
    const initial = await this.em.findOneOrFail(Obligation, {
      id: obligationId,
    });
    const period = await this.em.findOneOrFail(Period, {
      id: initial.periodId,
    });
    if (!this.orgoNational)
      throw new ServiceUnavailableException(
        'Verificarea Orgo nu este disponibilă.',
      );
    const expected = {
      nationalBani: initial.nationalBani,
      periodId: initial.periodId,
      orgoUserId: initial.orgoUserId,
    };
    const checked = await this.orgoNational.synchronize(
      user.id,
      {
        orgoUserId: initial.orgoUserId,
        startsOn: period.startsOn,
        endsOn: period.endsOn,
        amountBani: initial.nationalBani,
      },
      false,
    );
    if (checked.state !== 'synced')
      throw new ConflictException(
        'Plata națională pentru această perioadă nu este confirmată în Orgo. ' +
          checked.message,
      );
    return this.mutate(async (em) => {
      const o = await em.findOneOrFail(
        Obligation,
        { id: obligationId },
        { refresh: true },
      );
      if (
        o.nationalBani !== expected.nationalBani ||
        o.periodId !== expected.periodId ||
        o.orgoUserId !== expected.orgoUserId ||
        o.reviewState
      )
        throw new ConflictException(
          'Cotizația necesită verificare înainte de confirmare.',
        );
      if (
        (await em.findOne(Item, { obligationId })) ||
        (await em.findOne(Checkout, {
          obligationId,
          state: { $in: ['starting', 'pending', 'unknown'] },
        }))
      )
        throw new ConflictException(
          'Există deja un transfer național sau o plată în curs. Reconciliază înainte de confirmare.',
        );
      const base = period.prices[plan(o.plan)].baseBani ?? o.totalBani;
      const paid = await this.balance(em, o.id);
      const centerPaid = paid - (o.nationalDirectBani ?? 0);
      if (centerPaid > base - o.nationalBani)
        throw new ConflictException(
          'Centrul are deja alocată o sumă mai mare decât partea locală. Verifică alocările.',
        );
      o.totalBani = base;
      o.nationalDirectBani = o.nationalBani;
      o.nationalDirectEvidence = JSON.stringify({
        checkedAt: new Date().toISOString(),
        actorId: user.id,
        startsOn: period.startsOn,
        endsOn: period.endsOn,
        message: checked.message,
      });
      await em.flush();
      const remaining = base - o.nationalBani - centerPaid;
      if (remaining > 0) {
        const reference = text(b.reference, 200),
          receivedOn = date(b.receivedOn);
        let receipt = b.receiptId
          ? await em.findOneOrFail(Receipt, { id: uuid(b.receiptId) })
          : await em.findOne(Receipt, { method: 'bank', reference });
        if (!receipt) {
          receipt = em.create(Receipt, {
            periodId: o.periodId,
            method: 'bank',
            reference,
            receivedOn,
            amountBani:
              b.amountBani === undefined ? remaining : bani(b.amountBani),
            note: 'Partea locală; naționalul achitat direct în Orgo.',
            actorId: user.id,
            reviewRequired: false,
          });
          em.persist(receipt);
          await em.flush();
        }
        if (
          receipt.method !== 'bank' ||
          receipt.reference !== reference ||
          receipt.receivedOn !== receivedOn
        )
          throw new ConflictException(
            'Încasarea existentă nu corespunde datei și referinței.',
          );
        await this.allocateFeeWithin(em, user, {
          receiptId: receipt.id,
          obligationId,
          amountBani: remaining,
          note: 'Național verificat în Orgo; încasare exclusiv locală.',
        });
      }
      this.audit(em, user.id, 'national.direct-confirmed', o.id, {
        nationalBani: o.nationalBani,
        localAllocatedBani: remaining,
      });
      return { success: true };
    });
  }

  async bankReceipt(user: CurrentUser, input: unknown) {
    const body = record(input),
      periodId = uuid(body.periodId),
      reference = text(body.reference, 200),
      amountBani = bani(body.amountBani),
      receivedOn = date(body.receivedOn),
      note = text(body.note, 2000),
      method = body.method ?? 'bank';
    if (method !== 'bank' && method !== 'cash')
      throw new BadRequestException('Alege transfer bancar sau numerar.');
    const obligationId = body.obligationId ? uuid(body.obligationId) : null;
    const scoped = !this.isFinancialStaff(user);
    const acceptBase = body.acceptBase === true;
    if (acceptBase && (scoped || method !== 'bank' || !obligationId))
      throw new ForbiddenException();
    if (scoped && (!obligationId || body.allocations !== undefined))
      throw new ForbiddenException();
    return this.mutate(async (em) => {
      const period = await em.findOneOrFail(Period, { id: periodId });
      let previousTotalBani: number | undefined;
      let beforeBani = 0;
      if (obligationId) {
        const obligation = await em.findOneOrFail(
          Obligation,
          {
            id: obligationId,
          },
          { refresh: true },
        );
        await this.feeAccess(em, user, obligation, true);
        if (
          scoped &&
          (!period.active ||
            period.startsOn !== membershipPeriodFor(new Date()).startsOn ||
            obligation.reviewState ||
            !(await collectionAllowed(
              em,
              obligation.orgoUserId,
              period.startsOn,
            )) ||
            (await em.findOne(Checkout, {
              obligationId,
              state: { $in: ['starting', 'pending', 'unknown'] },
            })))
        )
          throw new ConflictException(
            'Cotizația nu poate fi încasată acum. Verifică perioada, situația membrului și plățile în curs.',
          );
        if (obligation.periodId !== periodId)
          throw new BadRequestException('Perioade diferite.');
        if (await this.paidPredecessor(em, obligation))
          throw new ConflictException(
            'Există o plată pe o fișă inactivă. Verifică alocarea existentă.',
          );
        const alreadyPaid = await this.balance(em, obligationId);
        beforeBani = alreadyPaid;
        if (alreadyPaid + amountBani > obligation.totalBani)
          throw new BadRequestException(
            'Suma depășește restul de plată al membrului.',
          );
        if (acceptBase) {
          const price = period.prices[plan(obligation.plan)];
          if (
            !period.active ||
            obligation.reviewState ||
            alreadyPaid ||
            price.baseBani !== amountBani ||
            price.totalBani !== obligation.totalBani ||
            obligation.totalBani - amountBani !== 500 ||
            (await em.findOne(Item, { obligationId })) ||
            (await em.findOne(Checkout, {
              obligationId,
              state: { $in: ['starting', 'pending', 'unknown'] },
            }))
          )
            throw new ConflictException(
              'Diferența de 5 lei nu poate fi eliminată. Verifică soldul, tariful și plățile în curs.',
            );
          previousTotalBani = obligation.totalBani;
          obligation.totalBani = amountBani;
        }
      }
      if (await em.findOne(Receipt, { method, reference }))
        throw new ConflictException('Referință de încasare deja înregistrată.');
      const receipt = em.create(Receipt, {
        periodId,
        amountBani,
        method,
        receivedOn,
        note,
        reference,
        actorId: user.id,
        reviewRequired: false,
      });
      em.persist(receipt);
      await em.flush();
      this.audit(
        em,
        user.id,
        method === 'cash' ? 'cash.received' : 'bank.received',
        receipt.id,
        {
          amountBani,
          method,
          ...(previousTotalBani && { previousTotalBani, obligationId }),
        },
      );
      if (obligationId) {
        const allocation = em.create(Allocation, {
          receiptId: receipt.id,
          obligationId,
          amountBani,
          actorId: user.id,
          note,
        });
        em.persist(allocation);
        await em.flush();
        this.audit(em, user.id, 'receipt.allocated', allocation.id, {
          beforeBani,
          afterBani: beforeBani + amountBani,
          receiptId: receipt.id,
          obligationId,
          amountBani,
        });
      }
      if (body.allocations !== undefined) {
        if (
          obligationId ||
          !Array.isArray(body.allocations) ||
          body.allocations.length > 100
        )
          throw new BadRequestException('Alocări invalide.');
        for (const row of body.allocations) {
          const allocation = { ...record(row), receiptId: receipt.id };
          if (record(row).purpose === 'admission')
            await this.allocateAdmissionWithin(em, user, allocation);
          else if (record(row).purpose === 'membership')
            await this.allocateFeeWithin(em, user, allocation);
          else throw new BadRequestException('Destinație de plată invalidă.');
        }
      }
      return receipt;
    });
  }

  async allocate(user: CurrentUser, input: unknown) {
    this.staff(user);
    const body = record(input),
      receiptId = uuid(body.receiptId),
      obligationId = uuid(body.obligationId),
      amountBani = bani(body.amountBani),
      note = text(body.note, 2000);
    return this.mutate((em) =>
      this.allocateFeeWithin(em, user, {
        receiptId,
        obligationId,
        amountBani,
        note,
      }),
    );
  }

  private async allocateFeeWithin(
    em: EntityManager,
    user: CurrentUser,
    input: unknown,
  ) {
    const body = record(input),
      receiptId = uuid(body.receiptId),
      obligationId = uuid(body.obligationId),
      amountBani = bani(body.amountBani),
      note = text(body.note, 2000);

    const receipt = await em.findOneOrFail(Receipt, { id: receiptId });
    const obligation = await em.findOneOrFail(Obligation, {
      id: obligationId,
    });
    if (
      receipt.checkoutId &&
      (await em.findOne(Checkout, { id: receipt.checkoutId }))?.purpose ===
        'admission'
    )
      throw new BadRequestException(
        'Adeziunea nu poate fi alocată la cotizație.',
      );
    if (receipt.periodId !== obligation.periodId)
      throw new BadRequestException('Perioade diferite.');
    if (receipt.reviewRequired && receipt.checkoutId) {
      const checkout = await em.findOneOrFail(Checkout, {
        id: receipt.checkoutId,
      });
      if (checkout.reviewRequired)
        throw new ConflictException(
          'Plată contestată sau restituită: necesită reconciliere.',
        );
    }
    if (
      (await receiptAllocated(em, receiptId)) + amountBani >
      receipt.amountBani - receipt.refundedBani
    )
      throw new BadRequestException('Alocarea depășește suma încasată.');
    const beforeBani = await this.balance(em, obligationId);
    if (beforeBani + amountBani > obligation.totalBani)
      throw new BadRequestException(
        'Alocarea depășește cotizația. Excedentul rămâne nealocat.',
      );
    const allocation = em.create(Allocation, {
      receiptId,
      obligationId,
      amountBani,
      actorId: user.id,
      note,
    });
    em.persist(allocation);
    receipt.reviewRequired = false;
    await em.flush();
    this.audit(em, user.id, 'receipt.allocated', allocation.id, {
      beforeBani,
      afterBani: beforeBani + amountBani,
      receiptId,
      obligationId,
      amountBani,
    });
    return allocation;
  }

  private async reassignment(
    em: EntityManager,
    user: CurrentUser,
    allocationId: string,
    targetObligationId: string,
  ) {
    if (!hasRole(user.roles, UserRole.Admin)) throw new ForbiddenException();
    const allocation = await em.findOneOrFail(Allocation, {
      id: uuid(allocationId),
    });
    const source = await em.findOneOrFail(Obligation, {
      id: allocation.obligationId,
    });
    const target = await em.findOneOrFail(Obligation, {
      id: uuid(targetObligationId),
    });
    const old = await em.findOneOrFail(ScoutMember, {
      orgoId: source.orgoUserId,
    });
    const active = await em.findOneOrFail(ScoutMember, {
      orgoId: target.orgoUserId,
    });
    const receipt = await em.findOneOrFail(Receipt, {
      id: allocation.receiptId,
    });
    const checkout = receipt.checkoutId
      ? await em.findOneOrFail(Checkout, { id: receipt.checkoutId })
      : null;
    const period = await em.findOneOrFail(Period, { id: target.periodId });
    const evidence = identityEvidence(old, active);
    const pair = { obligationId: { $in: [source.id, target.id] } };
    const sourcePaid = await this.balance(em, source.id);
    const targetPaid = await this.balance(em, target.id);
    const blockers: string[] = [];
    if (
      !evidence.compatible ||
      old.id === active.id ||
      old.status === 'active' ||
      old.supersededById ||
      old.localAccessEnabled ||
      active.status !== 'active' ||
      !(await collectionAllowed(em, target.orgoUserId, period.startsOn))
    )
      blockers.push('Identități incompatibile sau statut neeligibil');
    if (
      source.periodId !== target.periodId ||
      receipt.periodId !== target.periodId ||
      source.reviewState ||
      target.reviewState ||
      sourcePaid !== allocation.amountBani ||
      targetPaid !== 0 ||
      target.totalBani !== allocation.amountBani ||
      source.totalBani !== allocation.amountBani
    )
      blockers.push('Perioadă, sold sau verificare financiară');
    if (
      allocation.reversed ||
      receipt.refundedBani ||
      receipt.reviewRequired ||
      receipt.method !== 'card' ||
      receipt.amountBani !== allocation.amountBani ||
      (await receiptAllocated(em, receipt.id)) !== allocation.amountBani ||
      !checkout ||
      checkout.obligationId !== source.id ||
      checkout.periodId !== source.periodId ||
      checkout.amountBani !== receipt.amountBani ||
      checkout.purpose !== 'membership' ||
      checkout.state !== 'succeeded' ||
      checkout.reviewRequired
    )
      blockers.push('Încasare sau alocare neeligibilă');
    if (await em.count(Item, pair)) blockers.push('Există decont ONCR');
    if (
      await em.count(Checkout, {
        ...pair,
        purpose: 'membership',
        state: { $in: ['starting', 'pending', 'unknown'] },
      })
    )
      blockers.push('Există plăți în curs');
    const row = (m: ScoutMember, o: Obligation, paidBani: number) => ({
      memberId: m.id,
      memberName: m.name,
      orgoId: m.orgoId,
      status: m.status,
      revision: m.revision,
      remoteStatus:
        typeof m.remote?.status === 'string' ? m.remote.status : null,
      memberCreated: m.createdAt.toISOString(),
      orgoCreated: o.orgoCreatedAt?.toISOString() ?? null,
      obligationId: o.id,
      obligationCreated: o.createdAt.toISOString(),
      totalBani: o.totalBani,
      paidBani,
      reviewState: o.reviewState,
    });
    const history = await em.find(
      AuditEntry,
      {
        entityType: 'Member',
        entityId: { $in: [old.id, active.id] },
        action: 'members.orgo-status',
      },
      { orderBy: { id: 'desc' }, limit: 6 },
    );
    const summary = {
      statusChanges: history.map((event) => ({
        memberId: event.entityId,
        at: event.createdAt.toISOString(),
        from: event.metadata.from,
        to: event.metadata.to,
      })),
      recordedAt: receipt.createdAt.toISOString(),
      source: row(old, source, sourcePaid),
      target: row(active, target, targetPaid),
      evidence,
      allocationId,
      receiptId: receipt.id,
      amountBani: allocation.amountBani,
      receivedOn: receipt.receivedOn,
      provider: checkout?.provider,
      paymentState: checkout?.state,
      identifierKind: checkout?.identifierKind,
      checkoutCreated: checkout?.createdAt.toISOString(),
      periodId: period.id,
      blockers,
      effect:
        'Realocarea încasării și păstrarea fișei vechi ca istoric inactiv. Conturile și rolurile rămân separate.',
    };
    return { summary, allocation, old, active };
  }

  async diagnoseReassignment(
    user: CurrentUser,
    input: { allocationId: string; targetObligationId: string },
  ) {
    return (
      await this.reassignment(
        this.em.fork(),
        user,
        input.allocationId,
        input.targetObligationId,
      )
    ).summary;
  }

  async reassignCard(
    user: CurrentUser,
    input: { allocationId: string; targetObligationId: string; note: string },
    expected: unknown,
  ) {
    const note = text(input.note, 2000);
    return this.em.fork().transactional(async (em) => {
      await em.execute('select pg_advisory_xact_lock(9212026)');
      await em.execute('select pg_advisory_xact_lock(19102026)');
      const { summary, allocation, old, active } = await this.reassignment(
        em,
        user,
        input.allocationId,
        input.targetObligationId,
      );
      if (
        summary.blockers.length ||
        JSON.stringify(summary) !== JSON.stringify(expected)
      )
        throw new ConflictException('Realocarea necesită o nouă verificare.');
      allocation.reversed = true;
      old.supersededById = active.id;
      old.revision++;
      old.updatedAt = new Date();
      await em.flush();
      const replacement = await this.allocateFeeWithin(em, user, {
        receiptId: allocation.receiptId,
        obligationId: input.targetObligationId,
        amountBani: allocation.amountBani,
        note,
      });
      this.audit(em, user.id, 'allocation.reversed', allocation.id, {
        beforeBani: summary.source.paidBani,
        afterBani: summary.source.paidBani - allocation.amountBani,
        reason: note,
        replacementId: replacement.id,
        receiptId: allocation.receiptId,
        fromMember: old.id,
        toMember: active.id,
      });
      return { success: true, id: replacement.id };
    });
  }

  async reverse(user: CurrentUser, id: string, input: unknown) {
    this.staff(user);
    uuid(id);
    const note = text(record(input).note, 2000);
    return this.mutate(async (em) => {
      const allocation = await em.findOneOrFail(Allocation, { id });
      if (allocation.reversed)
        throw new ConflictException('Alocare deja anulată.');
      const beforeBani = await this.balance(em, allocation.obligationId);
      allocation.reversed = true;
      const item = await em.findOne(Item, {
        obligationId: allocation.obligationId,
      });
      if (item) item.orgoState = 'correction_required';
      this.audit(em, user.id, 'allocation.reversed', id, {
        reason: note,
        beforeBani,
        afterBani: beforeBani - allocation.amountBani,
      });
      await em.flush();
      await this.publishCurrentPrices(em, await this.paymentSettings(em));
      return { success: true };
    });
  }

  async reconcileReceipt(user: CurrentUser, id: string, input: unknown) {
    this.staff(user);
    uuid(id);
    const body = record(input),
      note = text(body.note, 2000);
    const refundedBani = Number(body.refundedBani);
    if (!Number.isSafeInteger(body.refundedBani) || refundedBani < 0)
      throw new BadRequestException('Sumă restituită invalidă.');
    return this.mutate(async (em) => {
      const receipt = await em.findOneOrFail(Receipt, { id });
      if (
        refundedBani < receipt.refundedBani ||
        refundedBani > receipt.amountBani
      )
        throw new BadRequestException(
          'Suma restituită cumulată nu poate scădea sau depăși încasarea.',
        );
      if ((await receiptAllocated(em, id)) > receipt.amountBani - refundedBani)
        throw new ConflictException(
          'Anulează mai întâi alocările afectate de restituire.',
        );
      const previousBani = receipt.refundedBani;
      receipt.refundedBani = refundedBani;
      receipt.reviewRequired = false;
      if (receipt.checkoutId) {
        const checkout = await em.findOneOrFail(Checkout, {
          id: receipt.checkoutId,
        });
        checkout.reviewRequired = false;
      }
      this.audit(em, user.id, 'receipt.reconciled', id, {
        previousBani,
        refundedBani,
        reason: note,
      });
      return receipt;
    });
  }

  async recordPayout(user: CurrentUser, input: unknown) {
    this.staff(user);
    const body = record(input);
    if (
      !Array.isArray(body.receiptIds) ||
      !body.receiptIds.length ||
      body.receiptIds.length > 500
    )
      throw new BadRequestException('Selectează încasările din decont.');
    const ids = [...new Set(body.receiptIds.map(uuid))],
      netBani = bani(body.netBani),
      chargesBani = Number(body.chargesBani);
    if (!Number.isSafeInteger(body.chargesBani) || chargesBani < 0)
      throw new BadRequestException('Costuri invalide.');
    return this.mutate(async (em) => {
      const receipts = await em.find(Receipt, { id: { $in: ids } });
      if (
        receipts.length !== ids.length ||
        receipts.some(
          (r) => r.method !== 'card' || r.payoutId || r.reviewRequired,
        )
      )
        throw new ConflictException(
          'Selectează plăți card verificate, încă nedecontate.',
        );
      const grossBani = receipts.reduce((s, r) => s + r.amountBani, 0),
        refundedBani = receipts.reduce((s, r) => s + r.refundedBani, 0);
      if (grossBani - refundedBani - chargesBani !== netBani)
        throw new BadRequestException(
          'Decontul nu se închide: brut − restituiri − costuri trebuie să fie egal cu suma netă.',
        );
      const reference = text(body.reference, 200);
      if (await em.findOne(Payout, { reference }))
        throw new ConflictException('Decont deja înregistrat.');
      const payout = em.create(Payout, {
        reference,
        receivedOn: date(body.receivedOn),
        grossBani,
        refundedBani,
        chargesBani,
        netBani,
        note: text(body.note, 2000),
        actorId: user.id,
      });
      em.persist(payout);
      await em.flush();
      for (const receipt of receipts) receipt.payoutId = payout.id;
      this.audit(em, user.id, 'payout.reconciled', payout.id, {
        grossBani,
        netBani,
        chargesBani,
        refundedBani,
      });
      return payout;
    });
  }

  async closeAttempt(user: CurrentUser, id: string, input: unknown) {
    this.staff(user);
    uuid(id);
    const evidence = text(record(input).evidence, 2000);
    const initial = await this.em.findOneOrFail(Checkout, { id });
    if (!['pending', 'unknown'].includes(initial.state))
      throw new ConflictException(
        'Plata nu poate fi anulată în această stare. Actualizează pagina.',
      );
    if (await this.em.findOne(Receipt, { checkoutId: id }))
      throw new ConflictException('Încasare deja confirmată.');
    // The submission claim sets unknown before sending the external request.
    // Do not allow manual closure while that request can still be running.
    if (Date.now() - initial.createdAt.getTime() < 120000)
      throw new ConflictException(
        'Inițiere recentă: așteaptă două minute și actualizează starea înainte de anulare.',
      );
    if (initial.provider === 'stripe' && initial.providerId) {
      const configuration = await this.configurationForCheckout('stripe', id);
      await this.stripe.expireUnpaid(
        initial.providerId,
        id,
        initial.amountBani,
        configuration,
      );
    }
    return this.mutate(async (em) => {
      const checkout = await em.findOneOrFail(
        Checkout,
        { id },
        { refresh: true },
      );
      if (!['pending', 'unknown'].includes(checkout.state))
        throw new ConflictException('Încercarea nu este în așteptare.');
      if (await em.findOne(Receipt, { checkoutId: id }))
        throw new ConflictException('Încasare deja confirmată.');
      checkout.state = 'failed';
      checkout.paymentUrl = null;
      this.audit(em, user.id, 'checkout.manually_closed', id, {
        reason: evidence,
        provider: checkout.provider,
        providerId: checkout.providerId,
        stripeExpirationVerified:
          initial.provider === 'stripe' && Boolean(initial.providerId),
      });
      await em.flush();
      await this.publishCurrentPrices(em, await this.paymentSettings(em));
      return { success: true };
    });
  }

  async nationalBatch(user: CurrentUser, input: unknown) {
    this.staff(user);
    const body = record(input);
    if (
      !Array.isArray(body.obligationIds) ||
      body.obligationIds.length < 1 ||
      body.obligationIds.length > 5000
    )
      throw new BadRequestException('Selectează membrii.');
    const ids = [...new Set(body.obligationIds.map(uuid))];
    return this.mutate(async (em) => {
      const obligations = await em.find(Obligation, { id: { $in: ids } });
      if (obligations.length !== ids.length)
        throw new BadRequestException('Cotizație inexistentă.');
      const periodId = obligations[0].periodId;
      if (obligations.some((o) => o.periodId !== periodId))
        throw new ConflictException(
          'Selectează cotizații dintr-o singură perioadă.',
        );
      const period = await em.findOneOrFail(Period, { id: periodId });
      const roster = await this.feeRoster(em, obligations, [period]);
      const allocations = await em.find(Allocation, {
        obligationId: { $in: ids },
        reversed: false,
      });
      const receipts = await em.find(Receipt, {
        id: { $in: [...new Set(allocations.map((a) => a.receiptId))] },
      });
      const validReceipts = new Set(
        receipts.filter((r) => !r.reviewRequired).map((r) => r.id),
      );
      const collected = new Map<string, number>();
      for (const a of allocations) {
        if (!validReceipts.has(a.receiptId))
          throw new ConflictException(
            'O încasare necesită verificare înainte de transfer.',
          );
        collected.set(
          a.obligationId,
          (collected.get(a.obligationId) ?? 0) + a.amountBani,
        );
      }
      const flagged = await em.find(Checkout, {
        periodId,
        $or: [{ state: 'unknown' }, { reviewRequired: true }],
      });
      for (const o of obligations) {
        if (o.nationalDirectBani > 0)
          throw new ConflictException(
            'Naționalul este deja achitat direct în Orgo, integral sau parțial.',
          );
        if (
          !roster.enabled(o) ||
          o.nationalBani <= 0 ||
          o.reviewState ||
          flagged.some(
            (c) =>
              c.purpose !== 'admission' &&
              (c.obligationId === o.id ||
                c.identifier === String(o.orgoUserId) ||
                c.identifier === o.cardId),
          )
        )
          throw new ConflictException(
            'Rezolvă verificarea cotizației înainte de transfer.',
          );
        if ((collected.get(o.id) ?? 0) < o.totalBani)
          throw new ConflictException('Cotizație neîncasată integral.');
      }
      if (await em.findOne(Item, { obligationId: { $in: ids } }))
        throw new ConflictException(
          'Partea națională este deja într-un transfer.',
        );
      const totalBani = obligations.reduce((sum, o) => sum + o.nationalBani, 0);
      if (
        body.expectedTotalBani !== undefined &&
        body.expectedTotalBani !== totalBani
      )
        throw new ConflictException(
          'Suma națională s-a schimbat. Verifică transferul înainte de confirmare.',
        );
      const batch = em.create(Batch, {
        transferredOn: date(body.transferredOn),
        reference: text(body.reference, 200),
        note: text(body.note, 2000),
        totalBani,
        actorId: user.id,
      });
      em.persist(batch);
      await em.flush();
      for (const obligation of obligations)
        em.persist(
          em.create(Item, {
            batchId: batch.id,
            obligationId: obligation.id,
            amountBani: obligation.nationalBani,
            orgoState: 'queued',
            orgoActorId: user.id,
          }),
        );
      this.audit(em, user.id, 'national.transferred', batch.id, {
        totalBani: batch.totalBani,
      });
      return batch;
    });
  }

  async confirmOrgo(user: CurrentUser, id: string, input: unknown) {
    this.staff(user);
    uuid(id);
    const evidence = text(record(input).evidence, 2000);
    return this.mutate(async (em) => {
      const item = await em.findOneOrFail(Item, { id });
      if (item.orgoState === 'correction_required')
        throw new ConflictException(
          'Rezolvă corecția financiară înainte de confirmare.',
        );
      if (['synced', 'manually_confirmed'].includes(item.orgoState))
        throw new ConflictException('Cotizația este deja confirmată.');
      if (item.orgoState === 'syncing')
        throw new ConflictException(
          'Sincronizarea ORGO este în curs. Așteaptă rezultatul.',
        );
      item.orgoState = 'manually_confirmed';
      item.evidence = evidence;
      item.orgoError = null;
      this.audit(em, user.id, 'orgo.manually_confirmed', id);
      return item;
    });
  }

  async retryOrgo(user: CurrentUser, id: string, input: unknown) {
    this.staff(user);
    uuid(id);
    const body = record(input);
    return this.mutate(async (em) => {
      const item = await em.findOneOrFail(Item, { id });
      if (item.orgoState === 'correction_required')
        throw new ConflictException(
          'Rezolvă corecția financiară înainte de sincronizare.',
        );
      if (
        ['synced', 'manually_confirmed', 'queued', 'syncing'].includes(
          item.orgoState,
        )
      )
        throw new ConflictException(
          'Cotizația este deja confirmată sau în curs.',
        );
      if (item.orgoState === 'unknown') {
        if (body.verifiedNotRecorded !== true) {
          item.orgoState = 'pending_approval';
        } else {
          item.evidence = text(body.evidence, 2000);
          item.orgoState = 'queued';
        }
      } else item.orgoState = 'queued';
      item.orgoError = null;
      item.orgoActorId = user.id;
      this.audit(em, user.id, 'orgo.retry_requested', id, {
        verifiedNotRecorded: body.verifiedNotRecorded === true,
        evidence: item.evidence,
      });
      return item;
    });
  }

  async checkout(input: unknown, user?: CurrentUser) {
    const body = record(input),
      periodId = uuid(body.periodId);
    if (body.acceptTerms !== true)
      throw new BadRequestException(
        'Acceptă termenii, politica de anulare și politica de confidențialitate.',
      );
    const purpose = this.paymentPurpose(body.purpose);
    const token = text(body.attemptToken, 100);
    if (!/^[A-Za-z0-9_-]{43}$/.test(token))
      throw new BadRequestException('Referință de plată invalidă.');
    const currentPeriod = await this.ensureCurrentPeriod();
    const lookupKey = user?.orgoConnection?.orgoUserId
      ? String(user.orgoConnection.orgoUserId)
      : body.identifier;
    if (lookupKey && this.memberOrgo) {
      const key = identifier(lookupKey);
      const current = await this.findObligationByIdentifier(
        this.em,
        currentPeriod.id,
        key,
      );
      if (
        !current ||
        !(await collectionAllowed(
          this.em,
          current.orgoUserId,
          currentPeriod.startsOn,
        ))
      )
        await this.refreshPaymentIdentity(key, currentPeriod.id);
    }
    if (purpose === 'membership') {
      const key = identifier(lookupKey);
      const obligation = await this.findObligationByIdentifier(
        this.em,
        periodId,
        key,
      );
      if (obligation) {
        await this.verifyNationalCredit(obligation.id, user, true);
        await this.em.findOneOrFail(
          Obligation,
          { id: obligation.id },
          { refresh: true },
        );
      }
    }
    const tokenHash = hash(token);
    const selected = await this.paymentSettings();
    const providerName = selected.activeProvider as PaymentProviderName;
    const providerEnvironment = selected.activeEnvironment as
      | 'sandbox'
      | 'test'
      | 'live';
    const providerRevision = await this.paymentConfigurations.activeRevision(
      providerName,
      providerEnvironment,
    );
    if (!providerRevision)
      throw new ServiceUnavailableException(
        `Procesatorul ${providerName === 'stripe' ? 'Stripe' : 'NETOPIA'} nu este configurat pentru acest mediu.`,
      );
    const checkout = await this.mutate(async (em) => {
      const settings = await this.paymentSettings(em);
      const activeRevision = await em.findOne(ProviderConfig, {
        id: providerRevision.id,
        provider: providerName,
        environment: providerEnvironment,
        active: true,
      });
      if (
        settings.activeProvider !== providerName ||
        settings.activeEnvironment !== providerEnvironment ||
        !activeRevision
      )
        throw new ConflictException(
          'Configurația plăților s-a schimbat. Reîncearcă inițierea.',
        );
      await em.findOneOrFail(Period, {
        id: periodId,
        active: true,
      });
      let obligation: Obligation | null = null;
      let entered: ReturnType<typeof identifier>;
      if (user) {
        if (!user.orgoConnection?.orgoUserId)
          throw new ForbiddenException('Cont fără ID ORGO.');
        obligation = await em.findOne(Obligation, {
          id: uuid(body.obligationId),
          orgoUserId: user.orgoConnection.orgoUserId,
          periodId,
        });
        if (!obligation)
          throw new NotFoundException(
            'Cotizația verificată nu este disponibilă.',
          );
        entered = identifier(String(obligation.orgoUserId));
      } else {
        entered = identifier(body.identifier);
        obligation = await this.findObligationByIdentifier(
          em,
          periodId,
          entered,
        );
        if (!obligation)
          throw new NotFoundException(
            'ID-ul nu corespunde unui membru eligibil din Centrul Local Cluj.',
          );
      }
      if (
        obligation.reviewState ||
        (purpose === 'membership' &&
          (await this.paidPredecessor(em, obligation)))
      )
        throw new ConflictException(
          'Cotizația necesită verificare financiară înainte de plată.',
        );
      const payablePeriod = await em.findOneOrFail(Period, { id: periodId });
      if (
        !(await collectionAllowed(
          em,
          obligation.orgoUserId,
          payablePeriod.startsOn,
        ))
      )
        throw new ConflictException(
          'Membrul nu este eligibil pentru plată în această perioadă.',
        );
      const previous = await em.findOne(Checkout, { tokenHash });
      if (previous) {
        if (previous.reviewRequired)
          throw new ConflictException(
            'Plata necesită verificare financiară înainte de continuare.',
          );
        if (
          (previous.purpose ?? 'membership') !== purpose ||
          previous.obligationId !== obligation.id ||
          previous.periodId !== periodId ||
          (body.amountBani !== undefined &&
            body.amountBani !== previous.amountBani)
        )
          throw new ConflictException(
            'Suma încercării existente diferă de totalul afișat sau beneficiarul s-a schimbat. Verifică plata anterioară înainte de a continua.',
          );
        return previous;
      }
      if (purpose === 'admission') {
        const admission = await this.admissionState(em, obligation.orgoUserId);
        if (admission.paid)
          throw new ConflictException(
            'Adeziunea a fost deja achitată. Se plătește o singură dată.',
          );
        this.requireNewMember(obligation);
        if (admission.blocked)
          throw new ConflictException(
            'Există o adeziune în curs sau care necesită verificare financiară.',
          );
      }
      const pending = await em.findOne(Checkout, {
        obligationId: obligation.id,
        purpose,
        state: { $in: ['starting', 'pending', 'unknown'] },
      });
      if (
        pending?.state === 'pending' &&
        user &&
        pending.paymentUrl &&
        !pending.reviewRequired &&
        (body.amountBani === undefined ||
          body.amountBani === pending.amountBani)
      ) {
        // Reattach the existing attempt to this browser, keeping its session,
        // provider reference and financial history intact. Never submit again.
        pending.tokenHash = tokenHash;
        this.audit(em, user?.id, 'checkout.resumed', pending.id);
        return pending;
      }
      if (pending)
        throw new ConflictException(
          'Există o plată în curs. Reia pagina inițială sau contactează responsabilul financiar.',
        );
      const planKey = plan(obligation.plan);
      const contributionBani =
        purpose === 'admission'
          ? await this.admissionRemaining(
              em,
              obligation.orgoUserId,
              obligation.memberName,
            )
          : obligation.totalBani - (await this.balance(em, obligation.id));
      if (contributionBani <= 0)
        throw new ConflictException('Cotizație deja plătită.');
      const amountBani = contributionBani;
      if (body.amountBani !== undefined && body.amountBani !== amountBani)
        throw new ConflictException(
          'Suma de plată s-a schimbat. Verifică noul total înainte de a continua.',
        );
      const attempt = em.create(Checkout, {
        id: randomUUID(),
        tokenHash,
        purpose,
        periodId,
        obligationId: obligation.id,
        identifier: entered.value,
        identifierKind: entered.kind,
        plan: planKey,
        amountBani,
        admissionExpectedBani:
          purpose === 'admission'
            ? ((await admissionEvidence(em, obligation.orgoUserId))
                .expectedBani ??
              (await admissionTariff(
                em,
                obligation.orgoUserId,
                obligation.memberName,
              )))
            : null,
        provider: providerName,
        providerConfigId: providerRevision.id,
        environment: providerRevision.configuration.environment,
        state: 'starting',
        termsVersion: MEMBERSHIP_TERMS_VERSION,
        termsAcceptedAt: new Date(),
      });
      em.persist(attempt);
      await em.flush();
      return attempt;
    });
    if (checkout.state !== 'starting')
      return { state: checkout.state, paymentUrl: checkout.paymentUrl };
    // Claim exactly one network submission, including concurrent retry requests.
    const claimed = await this.mutate(async (em) => {
      const fresh = await em.findOneOrFail(
        Checkout,
        { id: checkout.id },
        { refresh: true },
      );
      if (fresh.state !== 'starting' || fresh.reviewRequired) return false;
      fresh.state = 'unknown';
      return true;
    });
    if (!claimed) return { state: 'unknown', paymentUrl: null };
    try {
      if (!checkout.providerConfigId)
        throw new ServiceUnavailableException(
          'Revizia configurației pentru această plată nu este disponibilă.',
        );
      const startConfiguration = await this.paymentConfigurations.getRevision(
        checkout.provider as PaymentProviderName,
        checkout.providerConfigId,
      );
      if (
        !startConfiguration ||
        startConfiguration.environment !== checkout.environment
      )
        throw new ServiceUnavailableException(
          'Configurația inițială a plății nu mai este disponibilă.',
        );
      const beneficiary = checkout.obligationId
        ? await this.em.findOneOrFail(Obligation, { id: checkout.obligationId })
        : null;
      const checkoutPeriod = await this.em.findOneOrFail(Period, {
        id: checkout.periodId,
      });
      const startInput = {
        id: checkout.id,
        amountBani: checkout.amountBani,
        description:
          checkout.purpose === 'admission'
            ? 'Taxă de adeziune Centrul Local Cluj'
            : 'Cotizație Centrul Local Cluj',
        beneficiaryName: beneficiary
          ? beneficiaryDisplayName(beneficiary.memberName)
          : undefined,
        beneficiaryOrgoId: beneficiary?.orgoUserId,
        periodName: checkoutPeriod.name,
      };
      const started =
        startConfiguration.provider === 'stripe'
          ? await this.stripe.start(startInput, startConfiguration)
          : await this.netopia.start(startInput, startConfiguration);
      return await this.mutate(async (em) => {
        const fresh = await em.findOneOrFail(
          Checkout,
          { id: checkout.id },
          { refresh: true },
        );
        if (fresh.providerId && fresh.providerId !== started.providerId)
          throw new ConflictException('Referință NETOPIA inconsistentă.');
        fresh.providerId = started.providerId;
        fresh.paymentUrl = started.paymentUrl;
        if (fresh.state === 'unknown') fresh.state = 'pending';
        return {
          state: fresh.state,
          paymentUrl: fresh.reviewRequired ? null : fresh.paymentUrl,
        };
      });
    } catch (error) {
      if (error instanceof PaymentNotSubmittedException) {
        await this.mutate(async (em) => {
          const fresh = await em.findOneOrFail(
            Checkout,
            { id: checkout.id },
            { refresh: true },
          );
          if (fresh.state === 'unknown' && !fresh.providerId) {
            fresh.state = 'failed';
            this.audit(em, user?.id, 'checkout.not_submitted', fresh.id, {
              reason: error.message,
            });
          }
        });
        throw error;
      }
      // A lost response may still mean a charge exists. Do not create another.
      throw new ServiceUnavailableException(
        'Inițiere neconfirmată. Nu repeta plata; responsabilul financiar trebuie să verifice tranzacția.',
      );
    }
  }

  async status(token: string) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new NotFoundException();
    const checkout = await this.em.findOne(Checkout, {
      tokenHash: hash(token),
    });
    if (!checkout) throw new NotFoundException();
    return {
      state: checkout.state,
      purpose: checkout.purpose,
      amountBani: checkout.amountBani,
      provider: checkout.provider,
      environment: checkout.environment,
      requiresStaffReview: !checkout.obligationId || checkout.reviewRequired,
      paymentUrl:
        checkout.state === 'pending' && !checkout.reviewRequired
          ? checkout.paymentUrl
          : null,
    };
  }

  async restart(token: string) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new NotFoundException();
    const checkout = await this.em.findOne(Checkout, {
      tokenHash: hash(token),
    });
    if (!checkout) throw new NotFoundException();
    if (['succeeded', 'failed'].includes(checkout.state))
      return { success: true };
    if (
      checkout.provider !== 'stripe' ||
      checkout.state !== 'pending' ||
      !checkout.providerId ||
      checkout.reviewRequired
    )
      throw new ConflictException(
        'Această încercare trebuie verificată înainte de o nouă plată.',
      );
    const configuration = await this.configurationForCheckout(
      'stripe',
      checkout.id,
    );
    if (configuration.provider !== 'stripe') throw new ConflictException();
    await this.stripe.expireUnpaid(
      checkout.providerId,
      checkout.id,
      checkout.amountBani,
      configuration,
    );
    await this.mutate(async (em) => {
      const fresh = await em.findOneOrFail(
        Checkout,
        { id: checkout.id },
        { refresh: true },
      );
      if (fresh.state === 'succeeded' || fresh.reviewRequired)
        throw new ConflictException(
          'Plata a fost confirmată între timp. Actualizează situația cotizației.',
        );
      fresh.state = 'failed';
      fresh.paymentUrl = null;
      this.audit(em, undefined, 'checkout.expired_by_payer', fresh.id);
      await em.flush();
      await this.publishCurrentPrices(em, await this.paymentSettings(em));
    });
    return { success: true };
  }

  private untrustedNotificationBody(raw: Buffer) {
    try {
      return record(JSON.parse(raw.toString('utf8')));
    } catch {
      throw new BadRequestException('Notificare invalidă.');
    }
  }

  async notifyNetopia(raw: Buffer, token: string) {
    let orderId: string | undefined;
    let jwtValid = false;
    let status: number | undefined;
    let phase = 'payload_format';
    try {
      const unsigned = this.untrustedNotificationBody(raw);
      const id = uuid(record(unsigned.order).orderID);
      orderId = id;
      phase = 'checkout_configuration';
      const configuration = await this.configurationForCheckout('netopia', id);
      phase = 'jwt_verification';
      const body = this.netopia.verify(raw, token, configuration),
        payment = record(body.payment),
        order = record(body.order);
      jwtValid = true;
      phase = 'transaction_validation';
      if (uuid(order.orderID) !== id) throw new BadRequestException();
      const providerId = text(payment.ntpID, 100);
      if (!providerId)
        throw new BadRequestException('Identificator NETOPIA lipsă.');
      if (!Number.isInteger(payment.status)) throw new BadRequestException();
      if (
        payment.currency !== 'RON' ||
        typeof payment.amount !== 'number' ||
        !Number.isFinite(payment.amount) ||
        payment.amount <= 0 ||
        !Number.isSafeInteger(Math.round(payment.amount * 100)) ||
        Math.abs(payment.amount * 100 - Math.round(payment.amount * 100)) > 1e-8
      )
        throw new BadRequestException('Notificare NETOPIA invalidă.');
      const providerStatus = Number(payment.status);
      status = providerStatus;
      if (providerStatus < 1 || providerStatus > 23)
        throw new BadRequestException('Status NETOPIA invalid.');
      const reviewEvent = [8, 9, 10, 13, 16, 17].includes(providerStatus);
      const result = await this.applyPaymentEvent('netopia', raw, {
        checkoutId: id,
        providerId,
        providerStatus: String(providerStatus),
        amountBani: Math.round(payment.amount * 100),
        currency: 'RON',
        outcome: reviewEvent
          ? 'review'
          : [3, 5].includes(providerStatus)
            ? 'succeeded'
            : [4, 11, 12, 23].includes(providerStatus)
              ? 'failed'
              : 'pending',
      });
      this.logger.log({
        event: 'netopia.ipn.processing',
        timestamp: new Date().toISOString(),
        orderId,
        jwtValid,
        status,
        result,
      });
      return { errorCode: 0 };
    } catch (error) {
      this.logger.warn({
        event: 'netopia.ipn.processing',
        timestamp: new Date().toISOString(),
        orderId,
        jwtValid,
        status,
        result: 'rejected',
        phase,
        httpStatus: error instanceof HttpException ? error.getStatus() : 500,
      });
      throw error;
    }
  }

  async notifyStripe(raw: Buffer, signature: string) {
    const unsigned = this.untrustedNotificationBody(raw);
    const object = record(record(unsigned.data).object);
    const id = uuid(
      record(object.metadata).checkout_id ?? object.client_reference_id,
    );
    const configuration = await this.configurationForCheckout('stripe', id);
    await this.applyPaymentEvent(
      'stripe',
      raw,
      this.stripe.verify(raw, signature, configuration),
    );
    return { received: true };
  }

  private async configurationForCheckout(
    provider: 'netopia',
    id: string,
  ): Promise<NetopiaConfiguration>;
  private async configurationForCheckout(
    provider: 'stripe',
    id: string,
  ): Promise<StripeConfiguration>;
  private async configurationForCheckout(
    provider: PaymentProviderName,
    id: string,
  ): Promise<PaymentProviderConfiguration> {
    const checkout = await this.em.findOne(Checkout, { id, provider });
    if (!checkout) throw new BadRequestException('Plata notificată nu există.');
    if (!checkout.providerConfigId)
      throw new ServiceUnavailableException(
        'Revizia configurației pentru această plată nu este disponibilă.',
      );
    const configuration = await this.paymentConfigurations.getRevision(
      provider,
      checkout.providerConfigId,
    );
    if (!configuration || configuration.environment !== checkout.environment)
      throw new BadRequestException('Configurația plății nu corespunde.');
    return configuration;
  }

  private async applyPaymentEvent(
    provider: PaymentProviderName,
    raw: Buffer,
    event: VerifiedPaymentEvent,
  ) {
    const eventHash = hash(Buffer.concat([Buffer.from(`${provider}:`), raw]));
    return this.mutate(async (em) => {
      const checkout = await em.findOneOrFail(
        Checkout,
        { id: event.checkoutId },
        { refresh: true },
      );
      if (
        checkout.provider !== provider ||
        event.currency !== 'RON' ||
        (event.outcome === 'review'
          ? event.amountBani <= 0 || event.amountBani > checkout.amountBani
          : event.amountBani !== checkout.amountBani) ||
        (checkout.providerId && checkout.providerId !== event.providerId)
      )
        throw new BadRequestException('Notificarea nu corespunde plății.');
      if (await em.findOne(Event, { hash: eventHash })) return 'duplicate';
      checkout.providerId = event.providerId;
      em.persist(
        em.create(Event, {
          hash: eventHash,
          checkoutId: event.checkoutId,
          provider,
          providerStatus: event.providerStatus,
          amountBani: event.amountBani,
        }),
      );
      let receipt = await em.findOne(Receipt, {
        checkoutId: event.checkoutId,
      });
      if (event.outcome === 'review') {
        checkout.reviewRequired = true;
        if (receipt) {
          receipt.reviewRequired = true;
          for (const allocation of await em.find(Allocation, {
            receiptId: receipt.id,
            reversed: false,
          })) {
            const item = await em.findOne(Item, {
              obligationId: allocation.obligationId,
            });
            if (item) item.orgoState = 'correction_required';
          }
        }
      } else if (event.outcome === 'succeeded') {
        checkout.state = 'succeeded';
        if (!receipt) {
          receipt = em.create(Receipt, {
            periodId: checkout.periodId,
            checkoutId: event.checkoutId,
            amountBani: checkout.amountBani,
            method: 'card',
            receivedOn: new Date().toISOString().slice(0, 10),
            note: `${checkout.purpose === 'admission' ? 'Adeziune — ' : ''}${provider === 'stripe' ? 'Stripe' : 'NETOPIA'} — confirmare verificată`,
            reference: event.providerId,
            reviewRequired: !checkout.obligationId || checkout.reviewRequired,
          });
          em.persist(receipt);
          await em.flush();
          if (
            checkout.obligationId &&
            !checkout.reviewRequired &&
            checkout.purpose !== 'admission'
          ) {
            const obligation = await em.findOneOrFail(Obligation, {
              id: checkout.obligationId,
            });
            const available = Math.max(
              0,
              obligation.totalBani - (await this.balance(em, obligation.id)),
            );
            const allocated = Math.min(available, receipt.amountBani);
            if (allocated > 0)
              em.persist(
                em.create(Allocation, {
                  receiptId: receipt.id,
                  obligationId: obligation.id,
                  amountBani: allocated,
                  note: `Confirmare ${provider === 'stripe' ? 'Stripe' : 'NETOPIA'}`,
                }),
              );
            if (allocated < receipt.amountBani) receipt.reviewRequired = true;
          }
          this.audit(em, undefined, 'card.received', receipt.id);
        }
      } else if (event.outcome === 'failed' && checkout.state !== 'succeeded')
        checkout.state = 'failed';
      return 'processed';
    });
  }
}
