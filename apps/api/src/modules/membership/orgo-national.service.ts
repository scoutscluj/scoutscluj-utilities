import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { orgoPlan } from './orgo-fee-plan';
import { BASELINE_PLANS } from './membership.rules';
import {
  OrgoTokenService,
  OrgoRequestRejectedException,
} from '../auth/orgo-token.service';

const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Răspuns ORGO neașteptat.');
  return value as Record<string, unknown>;
};
const resourceId = (value: unknown): string => {
  const id =
    typeof value === 'object' && value
      ? object(value).id
      : typeof value === 'string'
        ? value.split('/').pop()
        : value;
  if (
    (typeof id !== 'string' && typeof id !== 'number') ||
    !/^[a-zA-Z0-9-]+$/.test(String(id))
  )
    throw new Error('Identificator ORGO lipsă sau invalid.');
  return String(id);
};
const amount = (value: unknown): number | null => {
  if (
    (typeof value !== 'number' && typeof value !== 'string') ||
    (typeof value === 'string' && !value.trim())
  )
    return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
};

export function nationalIntervals(
  target: Pick<NationalTarget, 'startsOn' | 'endsOn'>,
) {
  const candidates = new Set([`${target.startsOn}_${target.endsOn}`]);
  // Legacy local periods start in September; Orgo's annual fee starts in October.
  const year = Number(target.startsOn.slice(0, 4));
  if (
    target.startsOn === `${year}-09-01` &&
    target.endsOn === `${year + 1}-08-31`
  )
    candidates.add(`${year}-10-01_${year + 1}-09-30`);
  return candidates;
}

export type NationalTarget = {
  orgoUserId: number;
  startsOn: string;
  endsOn: string;
  amountBani: number;
};
export type NationalResult = {
  state:
    | 'synced'
    | 'partially_paid'
    | 'pending_approval'
    | 'failed'
    | 'unknown';
  paidBani?: number;
  evidence?: ReturnType<typeof nationalEvidence>;
  message: string;
};

function currencyCode(value: unknown): string | null {
  if (value == null || value === '') return null;
  if (typeof value === 'object' && !Array.isArray(value)) {
    const raw = object(value);
    return (
      currencyCode(raw.code ?? raw.isoCode ?? raw.alpha3 ?? raw['@id']) ??
      'invalid'
    );
  }
  if (typeof value !== 'string') return 'invalid';
  const iso = value
    .trim()
    .toUpperCase()
    .replace(/^\/API\/V1\/CURRENCIES\//, '');
  if (iso === 'LEI') return 'RON';
  return /^[A-Z]{3}$/.test(iso) ? iso : 'invalid';
}

function priceId(price: Record<string, unknown>) {
  const reference = price.id ?? price['@id'];
  return typeof reference === 'string' || typeof reference === 'number'
    ? String(reference).replace(/^\/api\/v1\/product_prices\//, '')
    : null;
}

function readCurrency(
  price: Record<string, unknown>,
  product: Record<string, unknown>,
  period: Record<string, unknown>,
  expectedBani: number,
  intervalId: string,
) {
  const id = priceId(price);
  const catalog =
    Array.isArray(product.productPrices) && id
      ? product.productPrices
          .filter(
            (entry): entry is Record<string, unknown> =>
              !!entry && typeof entry === 'object' && !Array.isArray(entry),
          )
          .filter((entry) => priceId(entry) === id)
      : [];
  if (catalog.length > 1) return { currency: null, source: 'ambiguous_price' };
  const fields = [
    ['member_price', price],
    ['period', period],
    ['catalog_price', catalog[0]],
    ['product', product],
  ] as const;
  let currency: string | null = null,
    source = 'missing';
  for (const [key, field] of fields) {
    if (!field) continue;
    for (const raw of [field.currency, field.currencyCode]) {
      const code = currencyCode(raw);
      if (!code) continue;
      if (code === 'invalid' || (currency && code !== currency))
        return { currency: null, source: 'conflict' };
      if (!currency) {
        currency = code;
        source = key;
      }
    }
  }
  if (currency) return { currency, source };
  // An annual ONCR aggregate can omit the currency on its compact price.
  // Recognize only full-year coverage at the configured plan's exact local
  // RON tariff. Never use this evidence for partial credit or external writes.
  const plan = orgoPlan(price) ?? orgoPlan(catalog[0]);
  const year = Number(intervalId.slice(0, 4));
  if (
    plan &&
    BASELINE_PLANS[plan].nationalBani === expectedBani &&
    intervalId === `${year}-10-01_${year + 1}-09-30` &&
    period.paidMonths === 12 &&
    period.unpaidMonths === 0 &&
    amount(period.paid) === expectedBani / 100 &&
    amount(period.unpaid) === 0 &&
    (!catalog[0] || !orgoPlan(catalog[0]) || orgoPlan(catalog[0]) === plan)
  )
    return { currency: 'RON', source: 'annual_plan' };
  return { currency: null, source };
}

// Expose only normalized, non-identifying fields from the unique annual interval.
function nationalEvidence(
  period: Record<string, unknown>,
  currency: unknown,
  expectedBani: number,
  intervalId: string,
  currencySource: string,
) {
  const inBani = (value: unknown) => {
    const n = amount(value);
    if (
      n === null ||
      !Number.isSafeInteger(Math.round(n * 100)) ||
      Math.abs(n * 100 - Math.round(n * 100)) > 1e-6
    )
      return null;
    return Math.round(n * 100);
  };
  const paid = inBani(period.paid),
    due = inBani(period.unpaid);
  const status = period.status;
  const label =
    typeof status === 'string' && /^[a-zA-Z_-]{1,30}$/.test(status)
      ? status
      : status === undefined
        ? null
        : 'unsupported';
  const reason = () => {
    if (period.exempt) return 'exempt';
    if (status === 'refunded') return 'refunded';
    if (status === 'pending' || period.isPending) return 'pending';
    if (currency !== 'RON') return 'currency_mismatch';
    if (paid === null || due === null) return 'invalid_amount';
    if (
      (status === 'paid' || status === undefined) &&
      paid >= expectedBani &&
      due === 0
    )
      return 'paid';
    if (status !== undefined && status !== 'short' && status !== 'unpaid')
      return 'status_mismatch';
    if (paid + due !== expectedBani) return 'amount_mismatch';
    if (
      !paid &&
      period.isPending !== null &&
      (period.isPending === undefined || period.isPending === false) &&
      (period.exempt === undefined || period.exempt === false)
    )
      return 'unpaid';
    if (paid > 0 && due > 0 && status !== 'unpaid') return 'partial';
    return 'inconsistent';
  };
  return {
    intervalId,
    currencySource,
    expectedBani,
    orgoPaidBani: paid,
    orgoDueBani: due,
    orgoStatus: label,
    currency:
      typeof currency === 'string' && /^[A-Z]{3}$/.test(currency)
        ? currency
        : null,
    paidMonths:
      typeof period.paidMonths === 'number' ? period.paidMonths : null,
    unpaidMonths:
      typeof period.unpaidMonths === 'number' ? period.unpaidMonths : null,
    reason: reason(),
  };
}

@Injectable()
export class OrgoNationalService {
  private readonly reads = new Map<string, Promise<NationalResult>>();
  constructor(
    private readonly tokens: OrgoTokenService,
    private readonly config: ConfigService,
  ) {}

  async synchronize(
    actorId: number | undefined,
    target: NationalTarget,
    allowCreate: boolean,
  ): Promise<NationalResult> {
    if (allowCreate) return this.perform(actorId, target, true);
    const credential = this.config.get<string>('ORGO_API_TOKEN')?.trim()
      ? 'server'
      : actorId;
    const key = JSON.stringify([credential, target]);
    const existing = this.reads.get(key);
    if (existing) return existing;
    const pending = this.perform(actorId, target, false);
    this.reads.set(key, pending);
    try {
      return await pending;
    } finally {
      if (this.reads.get(key) === pending) this.reads.delete(key);
    }
  }

  inspect(actorId: number, target: NationalTarget, delegated: boolean) {
    return delegated
      ? this.perform(actorId, target, false, true)
      : this.synchronize(actorId, target, false);
  }

  private async perform(
    actorId: number | undefined,
    target: NationalTarget,
    allowCreate: boolean,
    delegated = false,
  ): Promise<NationalResult> {
    let submitted = false;
    try {
      if (allowCreate && actorId === undefined)
        throw new Error('Scrierea în Orgo necesită un responsabil financiar.');
      if (!Number.isSafeInteger(target.amountBani) || target.amountBani <= 0)
        throw new Error('Suma națională trebuie să fie pozitivă.');
      // Read-only confirmation can use the center's server credentials. Writes
      // and their readback must still use the financial actor's OAuth token.
      const read = (path: string): Promise<unknown> =>
        allowCreate || delegated
          ? this.tokens.administrativeJson(actorId!, path)
          : this.tokens.apiJson(actorId, path);
      const member = object(await read(`/api/v1/users/${target.orgoUserId}`));
      if (Number(member.id) !== target.orgoUserId)
        throw new Error('Membrul ORGO nu corespunde.');
      const center = object(member.localCenter);
      const expectedId = this.config
        .get<string>('ORGO_LOCAL_CENTER_ID')
        ?.trim();
      const expectedName =
        this.config.get<string>('ORGO_LOCAL_CENTER_NAME') ||
        'Centrul Local Cluj';
      if (
        expectedId
          ? String(center.id) !== expectedId
          : String(center.name).trim().toLocaleLowerCase() !==
            expectedName.trim().toLocaleLowerCase()
      )
        throw new Error('Membrul nu aparține centrului local configurat.');
      const base = new URL(
        this.config.getOrThrow<string>('ORGO_OAUTH_BASE_URL'),
      );
      const payload = object(
        await read(
          `/api/v1/tenants?appHost=${encodeURIComponent(base.hostname)}`,
        ),
      );
      const tenants = payload['hydra:member'];
      if (!Array.isArray(tenants) || tenants.length !== 1)
        throw new Error(
          'Organizația ORGO nu poate fi identificată fără ambiguitate.',
        );
      const fees = object(object(object(tenants[0]).settingFeatures).fees);
      const product = object(
        await read(`/api/v1/products/${resourceId(fees.productUuid)}`),
      );
      const productId = resourceId(product);
      const price = object(member.feeTenantProductPrice);
      const candidates = nationalIntervals(target);
      let intervalId: string | undefined;
      const historyPath = `/api/v1/fee-history/tenant/${productId}?uid=${target.orgoUserId}`;
      const readPeriod = async () => {
        const history = await read(historyPath);
        if (!Array.isArray(history))
          throw new Error(
            'Istoricul cotizației ORGO are un format neașteptat.',
          );
        const periods = history
          .map(object)
          .filter((p) =>
            intervalId
              ? p.intervalId === intervalId
              : typeof p.intervalId === 'string' &&
                candidates.has(p.intervalId),
          );
        if (periods.length !== 1)
          throw new Error(
            'Perioada din Resurse nu corespunde unei perioade unice în ORGO.',
          );
        intervalId = String(periods[0].intervalId);
        return periods[0];
      };
      const period = await readPeriod();
      if (!allowCreate) {
        const { currency, source } = readCurrency(
          price,
          product,
          period,
          target.amountBani,
          intervalId!,
        );
        const evidence = nationalEvidence(
          period,
          currency,
          target.amountBani,
          intervalId!,
          source,
        );
        switch (evidence.reason) {
          case 'pending':
            return {
              state: 'pending_approval',
              evidence,
              message:
                'Înregistrarea există în ORGO și așteaptă aprobarea organizației naționale.',
            };
          case 'paid':
            return {
              state: 'synced',
              evidence,
              message: `Cotizație ORGO confirmată pentru ${intervalId?.replace('_', '–')}.`,
            };
          case 'partial':
            return {
              state: 'partially_paid',
              paidBani: evidence.orgoPaidBani!,
              evidence,
              message: 'Plată națională parțială confirmată în Orgo.',
            };
          default:
            return {
              state: 'unknown',
              evidence,
              message:
                evidence.reason === 'unpaid'
                  ? 'Orgo indică zero lei achitați pentru perioada verificată.'
                  : 'Plata nu este încă confirmată în ORGO. Verifică istoricul înainte de o nouă trimitere.',
            };
        }
      }
      const result = (
        period: Record<string, unknown>,
      ): NationalResult | null => {
        if (period.exempt || period.status === 'refunded') return null;
        if (period.status === 'pending' || period.isPending)
          return {
            state: 'pending_approval',
            message:
              'Înregistrarea există în ORGO și așteaptă aprobarea organizației naționale.',
          };
        const paid = amount(period.paid);
        const unpaid = amount(period.unpaid);
        if (
          (period.status === 'paid' || period.status === undefined) &&
          price.currency === 'RON' &&
          paid !== null &&
          paid > 0 &&
          unpaid === 0 &&
          Math.round(paid * 100) >= target.amountBani
        )
          return {
            state: 'synced',
            message: `Cotizație ORGO confirmată pentru ${intervalId?.replace('_', '–')}.`,
          };
        return null;
      };
      const existing = result(period);
      if (existing) return existing;
      if (
        period.exempt ||
        period.status === 'refunded' ||
        amount(period.paid) !== 0 ||
        amount(period.unpaid) === null ||
        Math.round(amount(period.unpaid)! * 100) !== target.amountBani ||
        price.currency !== 'RON'
      )
        throw new Error(
          'Suma sau situația perioadei ORGO nu corespunde transferului național. Verifică manual.',
        );
      submitted = true;
      await this.tokens.administrativeJson(actorId!, '/api/v1/fee_payments', {
        userId: target.orgoUserId,
        fees: {
          [`${target.orgoUserId}:${intervalId}`]: target.amountBani / 100,
        },
        type: 'tenant',
        method: 'check',
        markAsPaid: true,
        productPriceId:
          typeof price.id === 'number' ? price.id : resourceId(price),
        productId: resourceId(fees.productUuid),
      });
      return (
        result(await readPeriod()) ?? {
          state: 'unknown',
          message:
            'ORGO a primit cererea, dar confirmarea perioadei nu este încă disponibilă. Verifică în ORGO.',
        }
      );
    } catch (error) {
      return {
        state:
          submitted && !(error instanceof OrgoRequestRejectedException)
            ? 'unknown'
            : 'failed',
        message:
          error instanceof Error &&
          !(error instanceof ServiceUnavailableException)
            ? error.message
            : error instanceof ServiceUnavailableException
              ? error.message
              : 'Sincronizarea ORGO nu este disponibilă.',
      };
    }
  }
}
