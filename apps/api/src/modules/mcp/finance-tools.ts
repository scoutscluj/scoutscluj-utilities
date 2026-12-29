import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { FinanceService } from '../finance/finance.service';
import { FinancialDocumentStatus } from '../finance/entities/financial-document-status.enum';
import { MembershipService } from '../membership/membership.service';
import { hasRole } from '../auth/guards/roles.guard';
import { UserRole } from '../users/entities/user-role.enum';
import type { CurrentUser } from '../users/users.types';
import {
  Registry,
  date,
  ensure,
  id,
  label,
  page,
  paging,
  pick,
  uuid,
} from './tools';

const documentFields = 'id activityId activityTitle status updatedAt createdAt';
const obligationFields =
  'id memberName periodId totalBani paidBani nationalDirectBani reviewState structureId inactive admissionPaid admissionBlocked admissionExpectedBani admissionReceivedBani';
const receiptFields =
  'id periodId method amountBani receivedOn refundedBani admissionBani availableBani reviewRequired';
const allocationFields = 'id receiptId obligationId amountBani reversed';
const amountBani = id
  .max(100000000)
  .describe('Suma în bani, 100 bani = 1 leu.');
const admission = {
  obligationId: uuid.describe('Identifică membrul din evidența cotizațiilor.'),
  amountBani,
  expectedBani: amountBani
    .optional()
    .describe(
      'Tariful integral documentat. Pentru tarif istoric explică diferența în notă.',
    ),
};
const admissionSchema = z.strictObject(admission);
type Records = Awaited<ReturnType<MembershipService['accountingRecords']>>;
function admissionTarget(
  records: Records,
  input: z.infer<typeof admissionSchema>,
) {
  const row = ensure(
    records.obligations.find((o) => o.id === input.obligationId),
  );
  ensure(!row.inactive && !row.admissionPaid && !row.admissionBlocked);
  const expectedBani = input.expectedBani ?? row.admissionExpectedBani;
  ensure(
    expectedBani === row.admissionExpectedBani ||
      (row.admissionReceivedBani === 0 &&
        expectedBani === row.admissionExpectedBani - 500),
  );
  ensure(input.amountBani + row.admissionReceivedBani <= expectedBani);
  return {
    summary: pick(row, obligationFields),
    periodId: row.periodId,
    allocation: {
      purpose: 'admission',
      orgoUserId: row.orgoUserId,
      amountBani: input.amountBani,
      expectedBani,
    },
  };
}
@Injectable()
export class FinanceTools {
  constructor(
    private readonly membership: MembershipService,
    private readonly finance: FinanceService,
  ) {}
  add(r: Registry, u: CurrentUser, recordFees: boolean) {
    const m = this.membership,
      f = this.finance;
    r.read('cotizatii_proprii', 'Cotizațiile mele, sume în bani.', {}, () =>
      m.personalBalances(u),
    );
    const staff =
      hasRole(u.roles, UserRole.Admin) ||
      hasRole(u.roles, UserRole.FinanceManager);
    if (hasRole(u.roles, UserRole.Admin)) {
      const pair = { allocationId: uuid, targetObligationId: uuid };
      r.read(
        'cotizatie_diagnostic',
        'Compară alocarea existentă cu fișa activă și verifică dacă plata poate fi realocată.',
        pair,
        (input) => m.diagnoseReassignment(u, input),
      );
      r.write(
        'cotizatie_realocare',
        'Realocă integral plata cu cardul pe fișa activă. Păstrează fișa înlocuită ca istoric inactiv, fără transfer de acces.',
        { ...pair, note: label },
        async (input) => {
          const summary = await m.diagnoseReassignment(u, input);
          ensure(!summary.blockers.length);
          return { summary, execute: () => m.reassignCard(u, input, summary) };
        },
        true,
      );
      const correction = {
        allocationId: uuid,
        receiptId: uuid,
        obligationId: uuid,
        amountBani,
        note: label,
      };
      r.write(
        'cotizatie_corectie_extras',
        'Corectează viramentul existent conform extrasului, cu exact 5 lei în minus și data identică sau următoare. Necesită credit ONCR integral.',
        {
          ...correction,
          expectedAmountBani: amountBani,
          expectedReceivedOn: date,
          receivedOn: date,
        },
        (input) =>
          Promise.resolve({
            summary: input,
            execute: () => m.correctBankReceipt(u, input),
          }),
        true,
      );
      r.write(
        'cotizatie_imparte_excedent',
        'Alocă excedentul confirmat la ONCR din plata cu cardul către alt membru al familiei. Verifică relația de familie înainte de apel și documentează motivul.',
        { ...correction, targetObligationId: uuid },
        (input) =>
          Promise.resolve({
            summary: input,
            execute: () => m.splitCardExcess(u, input),
          }),
        true,
      );
    }
    if (staff || recordFees)
      r.write(
        'cotizatie_incasare',
        'Înregistrează și alocă o încasare. Folosește o referință unică, fără date bancare.',
        {
          obligationId: uuid,
          method: z.enum(['cash', 'bank']),
          amountBani,
          reference: label,
          receivedOn: date,
          note: label,
        },
        async (input) => {
          const row = await m.receiptPreview(u, input.obligationId);
          ensure(input.amountBani <= row.totalBani - row.paidBani);
          return {
            summary: row,
            execute: () =>
              m.bankReceipt(u, { ...input, periodId: row.periodId }),
          };
        },
        true,
      );
    if (staff) {
      r.read(
        'cotizatii',
        'Obligații cu plăți ONCR și adeziuni pe viață, încasări cu sold manual disponibil și alocări de cotizații. Sume în bani.',
        {
          ...paging,
          view: z.enum(['periods', 'obligations', 'receipts', 'allocations']),
          periodId: uuid.optional(),
          outstanding: z.boolean().optional(),
        },
        async ({ view, periodId, page: n, outstanding }) => {
          const records = await m.accountingRecords(u);
          if (view === 'periods')
            return page(records.periods, 'id name active startsOn endsOn', n);
          if (view === 'receipts')
            return page(
              records.receipts.filter(
                (x) => !periodId || x.periodId === periodId,
              ),
              receiptFields,
              n,
            );
          if (view === 'allocations') {
            const ids = new Set(
              records.obligations
                .filter((x) => !periodId || x.periodId === periodId)
                .map((x) => x.id),
            );
            return page(
              records.allocations.filter((x) => ids.has(x.obligationId)),
              allocationFields,
              n,
            );
          }
          return page(
            records.obligations.filter(
              (x) =>
                (!periodId || x.periodId === periodId) &&
                (!outstanding || x.totalBani > x.paidBani),
            ),
            obligationFields,
            n,
          );
        },
      );
      r.read(
        'cotizatie_situatie_oncr',
        'Citește perioada și sumele ONCR fără modificarea soldului. Opțional folosește accesul Orgo al titularului.',
        { obligationId: uuid, delegated: z.boolean().default(false) },
        ({ obligationId, delegated }) =>
          m.inspectNational(u, obligationId, delegated),
      );
      r.write(
        'cotizatie_accepta_baza',
        'Acceptă tariful de bază deja achitat când rămân exact 5 lei de procesare. Nu creează încasări.',
        { obligationId: uuid, note: label },
        async ({ obligationId, note }) => {
          const row = await m.receiptPreview(u, obligationId);
          ensure(row.active && row.totalBani - row.paidBani === 500);
          return {
            summary: row,
            execute: () => m.acceptPaidBase(u, obligationId, note),
          };
        },
        true,
      );
      r.write(
        'cotizatie_verifica_oncr',
        'Reverifică în Orgo plata națională pentru o cotizație cu sold restant. Poate actualiza soldul local sau semnala o suprapunere. Nu inițiază plăți.',
        { obligationId: uuid },
        async ({ obligationId }) => {
          const records = await m.accountingRecords(u);
          const row = ensure(
            records.obligations.find((o) => o.id === obligationId),
          );
          ensure(!row.inactive && row.paidBani < row.totalBani);
          return {
            summary: pick(row, obligationFields),
            execute: async () => {
              const checked = await m.refreshNational(u, { obligationId });
              return {
                state: checked.state,
                reason: 'reason' in checked ? checked.reason : undefined,
                success: checked.state !== 'failed',
              };
            },
          };
        },
        true,
      );
      r.write(
        'adeziune_incasare',
        'Înregistrează un virament nou pentru una sau mai multe adeziuni. Referință unică fără date bancare. Alocă ulterior soldul rămas.',
        {
          amountBani,
          receivedOn: date,
          reference: label,
          note: label,
          admissions: z.array(admissionSchema).min(1).max(10),
        },
        async ({ admissions, ...input }) => {
          const records = await m.accountingRecords(u);
          const targets = admissions.map((a) => admissionTarget(records, a));
          const periodId = targets[0].periodId;
          ensure(targets.every((t) => t.periodId === periodId));
          ensure(
            new Set(targets.map((t) => t.allocation.orgoUserId)).size ===
              targets.length,
          );
          const allocated = targets.reduce(
            (s, t) => s + t.allocation.amountBani,
            0,
          );
          ensure(allocated <= input.amountBani);
          ensure(
            !records.receipts.some(
              (r) => r.method === 'bank' && r.reference === input.reference,
            ),
          );
          return {
            summary: {
              members: targets.map((t) => t.summary),
              remainingBani: input.amountBani - allocated,
            },
            execute: () =>
              m.bankReceipt(u, {
                ...input,
                method: 'bank',
                periodId,
                allocations: targets.map((t) => ({
                  ...t.allocation,
                  note: input.note,
                })),
              }),
          };
        },
        true,
      );
      r.write(
        'adeziune_alocare',
        'Alocă pentru adeziune din soldul unui virament existent, fără o încasare nouă.',
        { ...admission, receiptId: uuid, note: label },
        async (input) => {
          const records = await m.accountingRecords(u);
          const target = admissionTarget(records, input);
          const receipt = ensure(
            records.receipts.find((r) => r.id === input.receiptId),
          );
          ensure(
            receipt.method === 'bank' &&
              receipt.periodId === target.periodId &&
              receipt.availableBani >= input.amountBani,
          );
          return {
            summary: {
              member: target.summary,
              receipt: pick(receipt, receiptFields),
            },
            execute: () =>
              m.allocateAdmission(u, {
                ...target.allocation,
                receiptId: receipt.id,
                note: input.note,
              }),
          };
        },
        true,
      );
      r.write(
        'cotizatie_alocare',
        'Alocă suma dintr-o încasare existentă.',
        { receiptId: uuid, obligationId: uuid, amountBani, note: label },
        async (input) => {
          const records = await m.accountingRecords(u);
          const receipt = ensure(
            records.receipts.find((x) => x.id === input.receiptId),
          );
          const obligation = ensure(
            records.obligations.find((x) => x.id === input.obligationId),
          );
          ensure(
            !obligation.inactive &&
              !receipt.reviewRequired &&
              receipt.availableBani >= input.amountBani &&
              receipt.periodId === obligation.periodId &&
              obligation.paidBani + input.amountBani <= obligation.totalBani,
          );
          const used =
            receipt.admissionBani +
            records.allocations
              .filter((x) => x.receiptId === receipt.id && !x.reversed)
              .reduce((s, v) => s + v.amountBani, 0);
          return {
            summary: {
              receipt: pick(receipt, receiptFields),
              used,
              obligation: pick(obligation, obligationFields),
            },
            execute: () => m.allocate(u, input),
          };
        },
        true,
      );
      r.write(
        'cotizatie_stornare',
        'Stornează alocarea selectată.',
        { allocationId: uuid, note: label },
        async ({ allocationId, note }) => {
          const records = await m.accountingRecords(u);
          const allocation = ensure(
            records.allocations.find(
              (x) => x.id === allocationId && !x.reversed,
            ),
          );
          return {
            summary: {
              ...pick(allocation, allocationFields),
              obligation: pick(
                ensure(
                  records.obligations.find(
                    (x) => x.id === allocation.obligationId,
                  ),
                ),
                obligationFields,
              ),
            },
            execute: () => m.reverse(u, allocationId, { note }),
          };
        },
      );
    }
    r.read(
      'documente_financiare',
      'Starea documentelor financiare vizibile.',
      { ...paging, activityId: id.optional() },
      async ({ activityId, page: n }) =>
        page(
          await f.listDocuments(u, { activityId: activityId?.toString() }),
          documentFields,
          n,
        ),
    );
    r.read(
      'document_istoric',
      'Schimbări de stare ale documentului.',
      { ...paging, documentId: id },
      async ({ documentId, page: n }) =>
        page(
          await f.listAudits(u, documentId),
          'fromStatus toStatus createdAt',
          n,
        ),
    );
    if (hasRole(u.roles, UserRole.FinanceManager)) {
      r.read('finante_sumar', 'Situația documentelor financiare.', {}, () =>
        f.getSummary(u),
      );
      const preview = async (documentId: number) =>
        pick(
          ensure((await f.listDocuments(u)).find((d) => d.id === documentId)),
          documentFields,
        );
      r.write(
        'document_stare',
        'Schimbă starea documentului financiar.',
        {
          documentId: id,
          status: z.enum(FinancialDocumentStatus),
          reviewerNotes: label.optional(),
        },
        async ({ documentId, ...input }) => ({
          summary: await preview(documentId),
          execute: () => f.updateDocumentStatus(u, documentId, input),
        }),
      );
      r.write(
        'document_trimite',
        'Trimite documentul financiar către contabilitate.',
        { documentId: id },
        async ({ documentId }) => ({
          summary: await preview(documentId),
          execute: () => f.sendDocumentToAccounting(u, documentId),
        }),
      );
    }
  }
}
