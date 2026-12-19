import { z } from 'zod';
import { ForbiddenException } from '@nestjs/common';

export const id = z.int().positive(),
  uuid = z.uuid(),
  date = z.iso.date();
export const label = z.string().trim().min(1).max(160);
export const paging = { page: id.max(10000).default(1) };
export const activity = { activityId: id };
export function ensure<T>(v: T): NonNullable<T> {
  if (!v) throw new ForbiddenException();
  return v;
}
type Fields = Record<string, string | number | boolean | null>;
export function pick(row: unknown, keys: string): Fields {
  const out: Fields = {};
  if (!row || typeof row !== 'object') return out;
  for (const k of keys.split(' ')) {
    const value = (row as Record<string, unknown>)[k];
    if (typeof value === 'string') out[k] = value.slice(0, 240);
    else if (
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      value === null
    )
      out[k] = value;
    else if (value instanceof Date) out[k] = value.toISOString();
  }
  return out;
}
export function rows(input: unknown): Record<string, unknown>[] {
  return z.array(z.record(z.string(), z.unknown())).parse(input);
}
export function page(items: unknown[], keys: string, n: number) {
  return {
    total: items.length,
    page: n,
    items: items.slice((n - 1) * 25, n * 25).map((r) => pick(r, keys)),
  };
}
export type Prepared = { summary: unknown; execute: () => Promise<unknown> };
export type Tool = {
  name: string;
  description: string;
  schema: z.ZodObject;
  mode: 'read' | 'direct' | 'confirm';
  prepare: (args: unknown) => Prepared | Promise<Prepared>;
};
export class Registry {
  readonly tools = new Map<string, Tool>();
  constructor(private readonly writable: boolean) {}
  read<T extends z.ZodRawShape>(
    name: string,
    description: string,
    shape: T,
    run: (input: z.output<z.ZodObject<T>>) => unknown,
  ) {
    const schema = z.strictObject(shape);
    this.tools.set(name, {
      name,
      description,
      schema,
      mode: 'read',
      prepare: (args) => {
        const input = schema.parse(args);
        return { summary: null, execute: () => Promise.resolve(run(input)) };
      },
    });
  }
  write<T extends z.ZodRawShape>(
    name: string,
    description: string,
    shape: T,
    prepare: (input: z.output<z.ZodObject<T>>) => Prepared | Promise<Prepared>,
    direct = false,
  ) {
    if (!this.writable) return;
    const body = z.strictObject(shape);
    const schema = body.extend({
      requestKey: z
        .string()
        .regex(/^[A-Za-z0-9_-]{8,100}$/)
        .describe(
          'Cheie unică. Refolosește doar la repetarea aceleiași cereri.',
        ),
    });
    this.tools.set(name, {
      name,
      description,
      schema,
      mode: direct ? 'direct' : 'confirm',
      prepare: (args) => {
        const { requestKey, ...input } = schema.parse(args) as Record<
          string,
          unknown
        >;
        void requestKey;
        return prepare(body.parse(input));
      },
    });
  }
}
