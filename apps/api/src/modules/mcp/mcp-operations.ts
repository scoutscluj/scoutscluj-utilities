import {
  Injectable,
  ForbiddenException,
  HttpException,
  ConflictException,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { operationContext } from '../audit/operation-context';
import { NotificationsService } from '../notifications/notifications.service';
import { UsersService } from '../users/users.service';
import { UserRole } from '../users/entities/user-role.enum';
import { hasOperationalAccess } from '../auth/operational-access';
import { McpAccess, hash, scopes, type Grant } from './mcp-access';
import { ActivityTools } from './activity-tools';
import { LogisticsTools } from './logistics-tools';
import { MemberTools } from './member-tools';
import { FinanceTools } from './finance-tools';
import {
  Registry,
  ensure,
  page,
  paging,
  pick,
  uuid,
  type Prepared,
  type Tool,
} from './tools';

type Operation = {
  id: string;
  connection: string;
  tool: string;
  status: string;
  args: Record<string, unknown>;
  baseline: string;
  fingerprint: string;
  result: unknown;
};
const digest = (data: unknown) =>
  hash(
    JSON.stringify(data, (_k, v: unknown): unknown =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(
            Object.entries(v).sort(([a], [b]) => a.localeCompare(b)),
          )
        : v,
    ),
  );
const visible = (row: Operation) => ({
  operationId: row.id,
  status: row.status,
  result: row.result,
});
const auditFields =
  'id action actorId entityType entityId activityId createdAt';

@Injectable()
export class McpOperations implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  constructor(
    private readonly db: McpAccess,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly users: UsersService,
    private readonly activities: ActivityTools,
    private readonly logistics: LogisticsTools,
    private readonly members: MemberTools,
    private readonly finance: FinanceTools,
  ) {}
  onModuleInit() {
    if (!this.db.origin) return;
    this.timer = setInterval(() => {
      void this.cleanup().catch(() => console.error('MCP cleanup failed'));
    }, 60000);
    this.timer.unref();
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }
  async cleanup() {
    await this.db.sql('delete from mcp_grants where expires<=now()');
    await this.db
      .sql(`update mcp_operations set status=case when status='pending' then 'expired' else 'uncertain' end,args=null
     where (status='pending' and created<=now()-interval '10 minutes') or (status='running' and created<=now()-interval '15 minutes')`);
  }
  async catalog(g: Grant) {
    const u = await this.db.actor(g.actor);
    const r = new Registry(g.scope.split(' ').includes(scopes[1]));
    const manager = await this.activities.add(r, u, this.db.origin);
    this.logistics.add(r, u, manager);
    const scope = await this.members.add(r, u, this.db.origin);
    this.finance.add(r, u, scope.recordFees);
    r.read('notificari', 'Starea notificărilor mele.', {}, async () =>
      pick(
        await this.notifications.getStatus(u),
        'configured activeDeviceCount',
      ),
    );
    if (manager || u.roles.includes(UserRole.FinanceManager))
      r.read(
        'jurnal_activitate',
        'Evenimente ale activității.',
        { ...paging, activityId: z.int().positive() },
        async ({ activityId, page: n }) =>
          page(await this.audit.listForActivity(u, activityId), auditFields, n),
      );
    if (hasOperationalAccess(u)) {
      r.read(
        'jurnal',
        'Jurnal operațional fără metadate private.',
        paging,
        async ({ page: n }) =>
          page(await this.audit.listGlobal(u), auditFields, n),
      );
      r.read(
        'audienta',
        'Număr de utilizatori și dispozitive abonate.',
        {},
        () => this.notifications.getBroadcastSummary(),
      );
      r.write(
        'notificare_generala',
        'Trimite notificarea tuturor abonaților.',
        {
          title: z.string().trim().min(1).max(100),
          body: z.string().trim().min(1).max(500),
        },
        async (input) => ({
          summary: await this.notifications.getBroadcastSummary(),
          execute: () => this.notifications.broadcast(u, input),
        }),
      );
    }
    if (u.roles.includes(UserRole.SuperAdmin))
      r.read(
        'utilizatori',
        'Conturi locale, fără date de contact.',
        paging,
        async ({ page: n }) =>
          page(await this.users.listAdminUsers(), 'id displayName', n),
      );
    r.read(
      'operatie_stare',
      'Verifică rezultatul unei acțiuni din această conexiune. Nu relansa o operație incertă.',
      { operationId: uuid },
      async ({ operationId }) => {
        const [row] = await this.db.sql<Operation>(
          'select id,status,result from mcp_operations where id=? and connection=?',
          [operationId, g.id],
        );
        return visible(ensure(row));
      },
    );
    return r.tools;
  }
  private async record(
    g: Grant,
    tool: string,
    id: string,
    status: string,
    args: unknown,
  ) {
    const target = pick(
      args,
      'memberId itemId documentId registrationId obligationId targetObligationId receiptId applicationId activityId allocationId jobId eventId mealId',
    );
    await this.audit.record({
      actorId: g.actor,
      action: 'mcp.' + status,
      entityType: 'MCP',
      entityId: id,
      metadata: { client: g.client, connection: g.id, tool, ...target },
    });
  }
  async call(g: Grant, name: string, input: unknown) {
    const id = randomUUID();
    const tool = (await this.catalog(g)).get(name);
    if (!tool) {
      await this.record(g, 'unknown', id, 'denied', {});
      throw new ForbiddenException();
    }
    const args = tool.schema.parse(input);
    if (tool.mode === 'read') {
      const data = await (await tool.prepare(args)).execute();
      await this.record(g, name, id, 'read', args);
      return data;
    }
    const key = z.string().parse(args.requestKey);
    const fingerprint = digest({ name, args });
    const existing = async () => {
      const [old] = await this.db.sql<Operation>(
        'select id,status,result,fingerprint from mcp_operations where connection=? and request_key=?',
        [g.id, key],
      );
      if (!old) return;
      if (old.fingerprint !== fingerprint) throw new ConflictException();
      return this.response(old);
    };
    const prior = await existing();
    if (prior) return prior;
    const pending = tool.mode === 'confirm';
    const prepared = await tool.prepare(args);
    const [created] = await this.db.sql<Operation>(
      `insert into mcp_operations(id,connection,request_key,tool,fingerprint,args,baseline,status)
     select ?,?,?,?,?,?::jsonb,?,? from mcp_grants where id=? and expires>now()
     on conflict(connection,request_key) do nothing returning id,status`,
      [
        id,
        g.id,
        key,
        name,
        fingerprint,
        pending ? JSON.stringify(args) : null,
        digest(prepared.summary),
        pending ? 'pending' : 'running',
        g.id,
      ],
    );
    if (!created) return ensure(await existing());
    if (!pending) return this.execute(g, tool, id, args, prepared);
    await this.record(g, name, id, 'pending', args);
    return this.response(created);
  }
  private response(row: Operation) {
    return {
      ...visible(row),
      ...(row.status === 'pending'
        ? {
            confirmationUrl:
              this.db.origin + '/profile/mcp?operation=' + row.id,
          }
        : {}),
    };
  }
  private async execute(
    g: Grant,
    tool: Tool,
    id: string,
    args: unknown,
    prepared: Prepared,
  ) {
    await this.record(g, tool.name, id, 'started', args);
    let status = 'done',
      result = {};
    try {
      result = pick(
        await operationContext.run({ mcpOperationId: id }, () =>
          prepared.execute(),
        ),
        'id title deadline state status success successCount failureCount revision' +
          (tool.name === 'cotizatie_verifica_oncr' ? ' reason' : ''),
      );
      if ('success' in result && result.success === false) status = 'failed';
    } catch (error) {
      status =
        error instanceof HttpException && error.getStatus() < 500
          ? 'failed'
          : 'uncertain';
    }
    await this.db.sql(
      'update mcp_operations set status=?,result=?::jsonb,args=null where id=?',
      [status, JSON.stringify(result), id],
    );
    await this.record(g, tool.name, id, status, args);
    return { operationId: id, status, result };
  }
  private async pending(actor: number, id: string) {
    const [row] = await this.db.sql<Operation>(
      `select o.* from mcp_operations o join mcp_grants g on g.id=o.connection
     where o.id=? and g.actor=? and o.status='pending' and o.created>now()-interval '10 minutes'`,
      [id, actor],
    );
    ensure(row);
    const grant = await this.db.grant(row.connection, actor);
    return { row, grant };
  }
  private async prepare(g: Grant, row: Operation) {
    const tool = ensure((await this.catalog(g)).get(row.tool));
    if (tool.mode !== 'confirm') throw new ForbiddenException();
    const prepared = await tool.prepare(row.args);
    if (
      digest({ name: row.tool, args: row.args }) !== row.fingerprint ||
      digest(prepared.summary) !== row.baseline
    ) {
      await this.db.sql(
        "update mcp_operations set status='expired',args=null where id=? and status='pending'",
        [row.id],
      );
      await this.record(g, tool.name, row.id, 'expired', row.args);
      throw new ConflictException();
    }
    return { tool, prepared };
  }
  async preview(actor: number, id: string) {
    const { row, grant } = await this.pending(actor, id);
    const { tool, prepared } = await this.prepare(grant, row);
    const args = { ...row.args };
    delete args.requestKey;
    return {
      id,
      client:
        this.db.clients.find((c) => c.id === grant.client)?.name ??
        grant.client,
      description: tool.description,
      args,
      summary: prepared.summary,
    };
  }
  async decide(actor: number, id: string, approve: boolean) {
    const { row, grant } = await this.pending(actor, id);
    const action = approve ? await this.prepare(grant, row) : null;
    const updated = await this.db.sql(
      `update mcp_operations set status=?,args=null where id=? and status='pending'
     and created>now()-interval '10 minutes' and connection in (select id from mcp_grants where actor=? and expires>now()) returning id`,
      [approve ? 'running' : 'declined', id, actor],
    );
    if (!updated.length) throw new ConflictException();
    if (action)
      return this.execute(grant, action.tool, id, row.args, action.prepared);
    await this.record(grant, row.tool, id, 'declined', row.args);
    return { status: 'declined' };
  }
}
