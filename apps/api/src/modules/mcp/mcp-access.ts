import { EntityManager } from '@mikro-orm/postgresql';
import {
  Injectable,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { redirectUriMatches } from '@modelcontextprotocol/sdk/server/auth/handlers/authorize.js';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { UsersService } from '../users/users.service';
import { ScoutMember } from '../members/entities/member.entity';

export const hash = (value: string) =>
  createHash('sha256').update(value).digest('base64url');
export const secret = () => randomBytes(32).toString('base64url');
export const scopes = ['resurse.read', 'resurse.write'];
export const validRedirect = (uri: string) => {
  const url = new URL(uri);
  return (
    !url.hash &&
    !url.username &&
    !url.password &&
    (url.protocol === 'https:' ||
      (url.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
  );
};
const clients = z
  .array(
    z.strictObject({
      id: z.string().regex(/^[\w-]{1,80}$/),
      name: z.string().min(1).max(80),
      redirect: z.url().refine(validRedirect),
    }),
  )
  .min(1);
export type Grant = {
  id: string;
  actor: number;
  client: string;
  scope: string;
  redirect_uri: string;
  expires: Date;
  state?: string;
};
@Injectable()
export class McpAccess {
  readonly origin: string;
  readonly clients: z.infer<typeof clients>;
  constructor(
    private readonly em: EntityManager,
    private readonly users: UsersService,
    private readonly config: ConfigService,
  ) {
    this.origin =
      config.get('MCP_ENABLED') === 'true'
        ? (config.get<string>('MCP_ORIGIN') ?? '')
        : '';
    if (
      config.get('MCP_ENABLED') === 'true' &&
      (!this.origin ||
        new URL(this.origin).origin !== this.origin ||
        !validRedirect(this.origin))
    )
      throw new Error('Invalid MCP_ORIGIN');
    this.clients = this.origin
      ? clients.parse(JSON.parse(config.get<string>('MCP_CLIENTS') ?? '[]'))
      : [];
    if (new Set(this.clients.map((c) => c.id)).size !== this.clients.length)
      throw new Error('Duplicate MCP client');
  }
  get resource() {
    return this.origin + '/api/mcp';
  }
  enabled() {
    if (!this.origin) throw new NotFoundException();
  }
  sql<T = Grant>(sql: string, params: unknown[] = []) {
    this.enabled();
    return this.em.fork().execute<T[]>(sql, params);
  }
  async actor(id: number) {
    this.enabled();
    const account = await this.users.findById(id);
    if (
      !account ||
      account.memberAccessDisabled ||
      !account.orgoConnection?.orgoUserId
    )
      throw new ForbiddenException();
    const member = await this.em.fork().findOne(ScoutMember, {
      orgoId: account.orgoConnection.orgoUserId,
      status: 'active',
    });
    const center = Number(this.config.get('ORGO_LOCAL_CENTER_ID'));
    if (
      !member ||
      (member.accountId && member.accountId !== id) ||
      (!member.localAccessEnabled &&
        (member.localAccessGrantedAt ||
          !center ||
          Number(member.remote?.localCenterId) !== center))
    )
      throw new ForbiddenException();
    return this.users.currentUser(account);
  }
  async grant(id: string, actor: number) {
    const [row] = await this.sql(
      'select id, actor, client, scope, redirect_uri from mcp_grants where id=? and actor=? and resource=? and expires>now() and access_hash is not null',
      [id, actor, this.resource],
    );
    if (
      !row ||
      !this.clients.some(
        (c) =>
          c.id === row.client &&
          redirectUriMatches(row.redirect_uri, c.redirect),
      )
    )
      throw new ForbiddenException();
    return row;
  }
}
