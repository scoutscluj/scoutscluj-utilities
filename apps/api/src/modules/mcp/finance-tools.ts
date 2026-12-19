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
const obligationFields = 'id memberName periodId totalBani paidBani';
const receiptFields = 'id periodId method amountBani receivedOn';
const allocationFields = 'id receiptId obligationId amountBani reversed';
const amountBani = id
  .max(100000000)
  .describe('Suma în bani, 100 bani = 1 leu.');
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
      );
    if (staff) {
      r.read(
        'cotizatii',
        'Obligații pe perioade, încasări și alocări, în bani.',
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
          const used = records.allocations
            .filter((x) => x.receiptId === receipt.id && !x.reversed)
            .reduce((s, v) => s + v.amountBani, 0);
          return {
            summary: {
              receipt: pick(receipt, receiptFields),
              used,
              obligation,
            },
            execute: () => m.allocate(u, input),
          };
        },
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
              obligation: ensure(
                records.obligations.find(
                  (x) => x.id === allocation.obligationId,
                ),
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
