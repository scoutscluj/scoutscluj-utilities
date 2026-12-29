// Run after building the API and migrating an isolated local mcp_test database.
require('reflect-metadata');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes, createHash } = require('node:crypto');
const { Client: Pg } = require('pg');
const { Test } = require('@nestjs/testing');
const { ConfigModule } = require('@nestjs/config');
const { MikroOrmModule } = require('@mikro-orm/nestjs');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const {
  StreamableHTTPClientTransport,
} = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { createMikroOrmOptions } = require('../dist/config/database.config');
const { McpModule } = require('../dist/modules/mcp/mcp.module');
const { mountOAuth } = require('../dist/modules/mcp/mcp-oauth');
const { SessionService } = require('../dist/modules/auth/session.service');
const { MembersWorker } = require('../dist/modules/members/members.worker');
const origin = 'http://127.0.0.1:36547',
  resource = origin + '/api/mcp',
  callback = 'http://127.0.0.1:36548/callback';
const client_id = 'test-client';
const redirect_uri = callback;
const key = () => randomUUID();
const request = (url, options = {}) =>
  fetch(url, { redirect: 'manual', ...options });
const post = (path, input, headers = {}) =>
  request(resource + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(input),
  });
const result = async (res) => {
  const body = await res.text();
  if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + body.slice(0, 200));
  return JSON.parse(body);
};
const token = (body) =>
  request(resource + '/oauth/token', {
    method: 'POST',
    body: new URLSearchParams({ client_id, resource, ...body }),
  });
const connect = async (account, choice) => {
  const code_verifier = randomBytes(32).toString('base64url');
  const code_challenge = createHash('sha256')
    .update(code_verifier)
    .digest('base64url');
  const state = key();
  const auth = await request(
    resource +
      '/oauth/authorize?' +
      new URLSearchParams({
        client_id,
        redirect_uri,
        resource,
        response_type: 'code',
        code_challenge,
        code_challenge_method: 'S256',
        scope: 'resurse.read resurse.write',
        state,
      }),
  );
  assert.equal(auth.status, 303, auth.headers.get('location'));
  const cookie = auth.headers.get('set-cookie').split(';')[0].split('=')[1];
  const preview = await result(await account({ action: 'authorize' }, cookie));
  assert.equal(preview.write, true);
  const input = { action: 'consent', choice, id: preview.id };
  const accepted = await result(await account(input, cookie));
  assert.equal((await account(input, cookie)).status, 403);
  const redirect = new URL(accepted.redirect);
  assert.equal(redirect.searchParams.get('state'), state);
  assert.equal(redirect.searchParams.get('iss'), origin);
  const exchange = {
    grant_type: 'authorization_code',
    code: redirect.searchParams.get('code'),
    code_verifier,
    redirect_uri,
  };
  assert.equal(
    (await token({ ...exchange, code_verifier: 'a'.repeat(43) })).status,
    400,
  );
  const tokens = await result(await token(exchange));
  assert.equal((await token(exchange)).status, 400);
  return { tokens, id: preview.id };
};
async function main() {
  const target = new URL(process.env.MCP_TEST_DATABASE_URL);
  assert.equal(target.hostname, '127.0.0.1');
  assert.equal(target.pathname, '/mcp_test');
  Object.assign(process.env, {
    MCP_ENABLED: 'true',
    MCP_ORIGIN: origin,
    MCP_CLIENTS: JSON.stringify([
      { id: client_id, name: 'Test', redirect: callback },
    ]),
    ORGO_LOCAL_CENTER_ID: '123',
    AUTH_SESSION_SECRET: key(),
  });
  const pg = new Pg({ connectionString: target.href });
  await pg.connect();
  const mod = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
      MikroOrmModule.forRoot({
        ...createMikroOrmOptions(),
        clientUrl: target.href,
      }),
      McpModule,
    ],
  })
    .overrideProvider(MembersWorker)
    .useValue({})
    .compile();
  const app = mod.createNestApplication();
  // Never contact Orgo during the authenticated layout bootstrap.
  const { MemberOrgoService } = require('../dist/modules/members/orgo.service');
  mod.get(MemberOrgoService).bootstrap = async () => ({});
  app.setGlobalPrefix('api');
  mountOAuth(app);
  const clients = [];
  let browser, callbackServer;
  if (process.env.MCP_TEST_WEB === 'true') {
    process.env.PUBLIC_API_BASE_URL = origin;
    process.env.ORIGIN = origin;
    const { handler } = await import('../../web/build/handler.js');
    app.use((req, res, next) =>
      req.url.startsWith('/api/') || req.url.startsWith('/.well-known/')
        ? next()
        : handler(req, res),
    );
    browser = await require('playwright').chromium.launch({
      headless: true,
      channel: process.env.PLAYWRIGHT_CHANNEL,
    });
  }
  try {
    await app.listen(36547, '127.0.0.1');
    const seed = async (roles) => {
      const user = (
        await pg.query(
          "insert into users(display_name,roles,created_at,updated_at) values('Membru test',$1,now(),now()) returning id",
          [roles],
        )
      ).rows[0];
      await pg.query(
        "insert into orgo_connections(user_id,orgo_user_id,profile,connected_at,last_login_at,updated_at) values($1,$1,'{}',now(),now(),now())",
        [user.id],
      );
      await pg.query(
        `insert into scout_members(id,name,account_id,orgo_id,profile,remote,status,created_at,updated_at) values ($1,'Test',$2,$2,'{}','{"localCenterId":123}','active',now(),now())`,
        [key(), user.id],
      );
      const cookie =
        'scoutscluj_session=' +
        app.get(SessionService).createSessionToken(user.id);
      return {
        ...user,
        cookie,
        account: (body, flow = '') =>
          post('/account', body, {
            cookie,
            origin,
            'x-mcp-account': '1',
            'x-mcp-flow': flow,
          }),
      };
    };
    const admin = await seed(['super_admin']),
      other = await seed([]);
    const open = async (access) => {
      const client = new Client({ name: 'test', version: '1' });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(resource), {
          requestInit: { headers: { Authorization: 'Bearer ' + access } },
        }),
      );
      clients.push(client);
      return client;
    };
    const call = async (client, name, args = {}) => {
      const answer = await client.callTool({ name, arguments: args });
      assert(!answer.isError, name + ': ' + answer.content[0].text);
      return JSON.parse(answer.content[0].text);
    };
    assert.equal((await post('', {}, { cookie: admin.cookie })).status, 401);
    assert.equal(
      (await post('', {}, { origin: 'https://invalid.example' })).status,
      403,
    );
    assert.equal(
      (
        await post('/oauth/register', {
          redirect_uris: ['https://invalid.example/'],
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await result(
          await request(
            origin + '/.well-known/oauth-protected-resource/api/mcp',
          ),
        )
      ).resource,
      resource,
    );
    assert.equal(
      (
        await result(
          await post('/oauth/register', {
            redirect_uris: [callback],
            token_endpoint_auth_method: 'none',
          }),
        )
      ).client_id,
      client_id,
    );
    const metadata = await result(
      await request(origin + '/.well-known/oauth-authorization-server'),
    );
    assert.equal(metadata.authorization_response_iss_parameter_supported, true);
    const invalid = await request(
      metadata.authorization_endpoint +
        '?' +
        new URLSearchParams({
          client_id,
          redirect_uri,
          resource,
          response_type: 'code',
          code_challenge: 'invalid',
          code_challenge_method: 'S256',
          state: 'test-state',
        }),
    );
    assert.equal(invalid.status, 302);
    const errorRedirect = new URL(invalid.headers.get('location'));
    assert.equal(errorRedirect.searchParams.get('iss'), metadata.issuer);
    assert.equal(errorRedirect.searchParams.get('state'), 'test-state');
    assert.equal(errorRedirect.searchParams.get('error'), 'invalid_request');
    const grant = await connect(admin.account, 'write');
    const read = await connect(other.account, 'read');
    const reader = await open(read.tokens.access_token),
      client = await open(grant.tokens.access_token);
    const base = await client.listTools();
    assert.equal(base.tools.length, 75);
    assert(!base.tools.some((t) => t.name === 'dosare_adulti'));
    await pg.query('update users set central_member_admin=true where id=$1', [
      admin.id,
    ]);
    const { tools } = await client.listTools();
    console.log('Registered', tools.length, 'tools');
    assert.equal(tools.length, 76);
    const { RequestContext, MikroORM } = require('@mikro-orm/core');
    const { McpOperations } = require('../dist/modules/mcp/mcp-operations');
    const { McpOAuth } = require('../dist/modules/mcp/mcp-oauth');
    const ops = app.get(McpOperations);
    await RequestContext.create(app.get(MikroORM).em, async () => {
      const active = (
        await app.get(McpOAuth).verifyAccessToken(grant.tokens.access_token)
      ).extra.grant;
      const registry = await ops.catalog(active);
      const readonly = await ops.catalog({ ...active, scope: 'resurse.read' });
      const example = require('./mcp-inputs.cjs');
      assert.deepEqual(
        [...registry.keys()].sort(),
        Object.keys(example).sort(),
      );
      for (const [name, tool] of registry) {
        const args = example[name];
        if (tool.mode !== 'read') args.requestKey = key();
        assert.equal(tool.schema.safeParse(args).success, true, name);
        assert.equal(
          tool.schema.safeParse({ ...args, actorId: other.id }).success,
          false,
          name,
        );
        assert.equal(readonly.has(name), tool.mode === 'read', name);
        if (tool.mode !== 'read') {
          assert.equal(
            tool.mode,
            [
              'obiectiv_nou',
              'activitate_noua',
              'orgo_actualizeaza',
              'orgo_reincearca',
              'cotizatie_verifica_oncr',
              'cotizatie_accepta_baza',
              'cotizatie_realocare',
              'cotizatie_corectie_extras',
              'cotizatie_imparte_excedent',
              'cotizatie_incasare',
              'cotizatie_alocare',
              'adeziune_incasare',
              'adeziune_alocare',
            ].includes(name)
              ? 'direct'
              : 'confirm',
            name,
          );
          assert.equal(
            tool.schema.safeParse({ ...args, requestKey: undefined }).success,
            false,
            name,
          );
        }
      }
    });
    for (const tool of tools) {
      assert.equal(tool.inputSchema.additionalProperties, false, tool.name);
      if (!tool.annotations.readOnlyHint)
        assert(tool.inputSchema.required.includes('requestKey'));
      assert(!tool.inputSchema.properties.actorId);
    }
    assert(
      (await reader.listTools()).tools.every(
        (t) =>
          t.annotations.readOnlyHint &&
          !['utilizatori', 'jurnal'].includes(t.name),
      ),
    );
    const limitedTools = (await reader.listTools()).tools;
    for (const name of [
      'cotizatii_unitate',
      'cotizatie_incasare',
      'cotizatie_verifica_oncr',
      'cotizatie_situatie_oncr',
      'cotizatie_accepta_baza',
      'cotizatie_realocare',
      'cotizatie_corectie_extras',
      'cotizatie_imparte_excedent',
      'cotizatie_diagnostic',
      'adeziune_incasare',
      'adeziune_alocare',
      'cotizatii',
      'dosare_adulti',
      'meniu',
      'admiteri',
      'orgo_sincronizari',
      'orgo_actualizeaza',
      'orgo_stare',
      'finante_sumar',
      'jurnal_activitate',
      'consiliu',
      'audienta',
    ])
      assert(!limitedTools.some((t) => t.name === name), name);
    assert.equal((await call(client, 'profil')).id, admin.id);
    assert.equal((await call(reader, 'profil')).id, other.id);
    {
      const {
        MemberOrgoService,
      } = require('../dist/modules/members/orgo.service');
      const orgo = app.get(MemberOrgoService);
      let refreshes = 0;
      orgo.refresh = async (user) => {
        assert.equal(user.id, admin.id);
        refreshes++;
        return { state: 'running' };
      };
      orgo.refreshStatus = async () => ({
        state: 'succeeded',
        lastSucceededAt: null,
      });
      const sync = { requestKey: key() };
      assert(
        (await reader.callTool({ name: 'orgo_actualizeaza', arguments: sync }))
          .isError,
      );
      const started = await call(client, 'orgo_actualizeaza', sync);
      assert.equal(started.status, 'done');
      assert.equal(started.result.state, 'running');
      assert.equal(
        (await call(client, 'orgo_actualizeaza', sync)).operationId,
        started.operationId,
      );
      assert.equal(refreshes, 1);
      assert.equal((await call(client, 'orgo_stare')).state, 'succeeded');
    }
    const objective = {
      title: 'Plan camp',
      description: 'Pregătire',
      deadline: '2030-07-12',
      requestKey: key(),
    };
    assert(
      (await reader.callTool({ name: 'obiectiv_nou', arguments: objective }))
        .isError,
    );
    assert(
      (
        await client.callTool({
          name: 'obiectiv_nou',
          arguments: { ...objective, actor: other.id },
        })
      ).isError,
    );
    const created = await call(client, 'obiectiv_nou', objective);
    assert.equal(created.status, 'done');
    assert.equal(
      (await call(client, 'obiectiv_nou', objective)).operationId,
      created.operationId,
    );
    assert.equal((await call(client, 'obiective')).total, 1);
    assert.equal((await call(reader, 'obiective')).total, 0);
    const prepare = () =>
      call(client, 'inventar_adauga', {
        name: 'Cort ' + key(),
        quantity: 2,
        requestKey: key(),
      });
    const pending = await prepare();
    assert.equal(pending.status, 'pending');
    const input = { action: 'decide', id: pending.operationId, approve: true };
    const before = await result(
      await admin.account({ ...input, action: 'preview', approve: undefined }),
    );
    assert.equal(
      (await call(client, 'inventar', { search: before.args.name })).total,
      0,
    );
    assert(!(await other.account(input)).ok);
    assert.equal(
      (
        await post('/account', input, {
          authorization: 'Bearer ' + grant.tokens.access_token,
        })
      ).status,
      401,
    );
    assert(
      (
        await reader.callTool({
          name: 'operatie_stare',
          arguments: { operationId: input.id },
        })
      ).isError,
    );
    const replies = await Promise.all([
      admin.account(input),
      admin.account(input),
    ]);
    assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409]);
    const saved = await call(client, 'operatie_stare', {
      operationId: input.id,
    });
    assert.equal(saved.status, 'done');
    assert.equal(
      (await call(client, 'inventar', { search: before.args.name })).total,
      1,
    );
    const reject = await prepare();
    assert.equal(
      (
        await result(
          await admin.account({
            ...input,
            id: reject.operationId,
            approve: false,
          }),
        )
      ).status,
      'declined',
    );
    assert(!(await admin.account({ ...input, id: reject.operationId })).ok);
    const stale = await call(client, 'inventar_modifica', {
      itemId: saved.result.id,
      quantity: 8,
      requestKey: key(),
    });
    await pg.query('update inventory_items set quantity=5 where id=$1', [
      saved.result.id,
    ]);
    assert.equal(
      (await admin.account({ ...input, id: stale.operationId })).status,
      409,
    );
    const expired = await prepare();
    await pg.query(
      "update mcp_operations set created=now()-interval '11 minutes' where id=$1",
      [expired.operationId],
    );
    assert(!(await admin.account({ ...input, id: expired.operationId })).ok);
    const activity = await call(client, 'activitate_noua', {
      title: 'Test camp',
      type: 'camp',
      startDate: '2030-07-12',
      endDate: '2030-07-15',
      requestKey: key(),
    });
    assert.equal(activity.status, 'done');
    const activityId = activity.result.id;
    const plan = await call(client, 'bucatarie_plan', {
      activityId,
      defaultParticipantCount: 10,
      requestKey: key(),
    });
    assert.equal(
      (await result(await admin.account({ ...input, id: plan.operationId })))
        .status,
      'done',
    );
    assert.equal((await call(client, 'meniu', { activityId })).days.total, 4);
    for (const tool of [
      'activitati',
      'inventar_optiuni',
      'unitati',
      'membri',
      'dosar_propriu',
      'dosare_adulti',
      'admiteri',
      'consiliu',
      'notificari',
      'documente_financiare',
      'finante_sumar',
      'jurnal',
      'documente_referinta',
      'utilizatori',
      'cotizatii_proprii',
    ]) {
      const data = await call(client, tool);
      assert.doesNotMatch(
        JSON.stringify(data),
        /managementToken|medical_relevant|birthDate|cardId|apiToken|session_token|email|profileImage|fileData/,
      );
    }
    const period = key(),
      obligationId = key();
    await pg.query(
      "insert into membership_periods(id,name,starts_on,ends_on,prices,created_at) values($1,$2,'2031-01-01','2031-12-31','{}',now()) on conflict do nothing",
      [period, key()],
    );
    const actualPeriod = (
      await pg.query(
        "select id from membership_periods where starts_on='2031-01-01'",
      )
    ).rows[0].id;
    await pg.query(
      "insert into membership_obligations(id,period_id,orgo_user_id,member_name,plan,total_bani,national_bani,verification_note,created_at) values($1,$2,$3,'Membru sintetic','normal',12000,5000,'test',now())",
      [obligationId, actualPeriod, admin.id],
    );
    const {
      OrgoNationalService,
    } = require('../dist/modules/membership/orgo-national.service');
    let checks = 0;
    mod.get(OrgoNationalService).synchronize = async (
      actor,
      target,
      allowCreate,
    ) => {
      assert.equal(actor, admin.id);
      assert.equal(target.orgoUserId, admin.id);
      assert.equal(allowCreate, false);
      checks++;
      return {
        state: 'unknown',
        message: 'test',
        evidence: { reason: 'unpaid' },
      };
    };
    mod.get(OrgoNationalService).inspect = async (actor, target, delegated) => {
      assert.equal(actor, admin.id);
      assert.equal(target.orgoUserId, admin.id);
      assert.equal(delegated, false);
      return {
        state: 'unknown',
        evidence: { orgoPaidBani: 0, orgoDueBani: 5000, reason: 'unpaid' },
      };
    };
    const evidence = await call(client, 'cotizatie_situatie_oncr', {
      obligationId,
    });
    assert.equal(evidence.state, 'unpaid');
    assert.equal(evidence.evidence.orgoDueBani, 5000);
    assert.equal(checks, 0);
    assert(
      (
        await client.callTool({
          name: 'cotizatie_accepta_baza',
          arguments: { obligationId, note: 'Test', requestKey: key() },
        })
      ).isError,
    );
    const recheck = await call(client, 'cotizatie_verifica_oncr', {
      obligationId,
      requestKey: key(),
    });
    assert.equal(recheck.status, 'done');
    assert.equal(recheck.result.state, 'unpaid');
    assert.equal(recheck.result.reason, 'unpaid');
    assert.equal(recheck.confirmationUrl, undefined);
    assert(!(await other.account({ ...input, id: recheck.operationId })).ok);
    assert.equal(checks, 1);
    {
      const old = key(),
        active = key(),
        source = key(),
        target = key(),
        checkout = key(),
        payment = key(),
        allocation = key();
      const oldOrgo = 100000000 + admin.id * 2;
      const {
        ScoutMember,
      } = require('../dist/modules/members/entities/member.entity');
      const {
        MembersService,
      } = require('../dist/modules/members/members.service');
      const {
        MembershipService,
      } = require('../dist/modules/membership/membership.service');
      const {
        MembershipObligation,
      } = require('../dist/modules/membership/entities/membership.entity');
      const directory = app.get(MembersService);
      const em = app.get(MikroORM).em.fork();
      await pg.query(
        `insert into scout_members(id,orgo_id,name,status,birth_date,profile,created_at,updated_at)
        values ($1,$3,'Test Dublură','inactive','2000-05-01','{}',now(),now()),($2,$4,'Test Dublura','active','2000-05-01','{}',now(),now())`,
        [old, active, oldOrgo, oldOrgo + 1],
      );
      await pg.query(
        `insert into membership_obligations(id,period_id,orgo_user_id,member_name,plan,total_bani,national_bani,verification_note,created_at)
        values ($1,$3,$4,'Test Dublură','normal',12000,5000,'test',now()),($2,$3,$5,'Test Dublura','normal',12000,5000,'test',now())`,
        [source, target, actualPeriod, oldOrgo, oldOrgo + 1],
      );
      await pg.query(
        `insert into membership_checkouts(id,token_hash,period_id,obligation_id,identifier,identifier_kind,plan,amount_bani,provider,environment,state,terms_version,terms_accepted_at,created_at)
        values ($1,$2,$3,$4,'test','orgo','normal',12000,'netopia','sandbox','succeeded','test',now(),now())`,
        [checkout, key(), actualPeriod, source],
      );
      await pg.query(
        `insert into membership_receipts(id,period_id,checkout_id,amount_bani,method,received_on,note,reference,created_at)
        values ($1,$2,$3,12000,'card','2031-02-01','test',$4,now())`,
        [payment, actualPeriod, checkout, key()],
      );
      await pg.query(
        `insert into membership_allocations(id,receipt_id,obligation_id,amount_bani,note,created_at)
        values ($1,$2,$3,12000,'test',now())`,
        [allocation, payment, source],
      );
      const paidTwice = () =>
        app.get(MembershipService).paidPredecessor(em.fork(), row);
      const row = await em.findOneOrFail(MembershipObligation, { id: target });
      assert.equal(await paidTwice(), true);
      const tryRefresh = async () =>
        em.fork().transactional(async (tx) => {
          const m = await tx.findOneOrFail(ScoutMember, { id: old });
          await directory.applyOrgoStatus(tx, m, 'active');
          return m.status;
        });
      assert.equal(await tryRefresh(), 'review');
      await pg.query("update scout_members set status='inactive' where id=$1", [
        old,
      ]);
      const pair = { allocationId: allocation, targetObligationId: target };
      const check = () => call(client, 'cotizatie_diagnostic', pair);
      const info = await check();
      assert.deepEqual(info.blockers, []);
      assert.equal(info.statusChanges[0].to, 'review');
      await pg.query(
        'update membership_receipts set review_required=true where id=$1',
        [payment],
      );
      assert((await check()).blockers.length);
      await pg.query(
        'update membership_receipts set review_required=false where id=$1',
        [payment],
      );
      await pg.query(
        "update scout_members set birth_date='2000-05-02' where id=$1",
        [active],
      );
      assert((await check()).blockers.length);
      await pg.query(
        "update scout_members set birth_date='2000-05-01' where id=$1",
        [active],
      );
      assert.doesNotMatch(JSON.stringify(info), /2000-05-01|tokenHash|cardId/);
      const args = { ...pair, note: 'Test', requestKey: key() };
      const proposal = await call(client, 'cotizatie_realocare', args);
      const live = async () =>
        (
          await pg.query(
            'select obligation_id,amount_bani from membership_allocations where receipt_id=$1 and not reversed',
            [payment],
          )
        ).rows;
      assert.equal(proposal.status, 'done');
      assert(!(await other.account({ ...input, id: proposal.operationId })).ok);
      assert.equal(
        (await call(client, 'cotizatie_realocare', args)).operationId,
        proposal.operationId,
      );
      assert.deepEqual(await live(), [
        { obligation_id: target, amount_bani: 12000 },
      ]);
      assert.equal(
        (
          await pg.query(
            'select id from membership_receipts where checkout_id=$1',
            [checkout],
          )
        ).rowCount,
        1,
      );
      assert.equal(await tryRefresh(), 'inactive');
      assert.equal(await paidTwice(), false);
      assert((await check()).blockers.length);
    }
    const receiptInput = {
      obligationId,
      receivedOn: '2031-02-01',
      amountBani: 12000,
      method: 'cash',
      reference: key(),
      note: 'Test',
      requestKey: key(),
    };
    const receipt = await call(client, 'cotizatie_incasare', receiptInput);
    assert.equal(receipt.status, 'done');
    assert.equal(
      (await call(client, 'cotizatie_incasare', receiptInput)).operationId,
      receipt.operationId,
    );
    const entries = async () =>
      (
        await pg.query(
          'select amount_bani from membership_allocations where obligation_id=$1 and not reversed',
          [obligationId],
        )
      ).rows;
    assert.deepEqual(await entries(), [{ amount_bani: 12000 }]);
    const auditChange = (
      await pg.query(
        "select metadata from app_audit_entries where action='membership.receipt.allocated' and metadata->>'mcpOperationId'=$1",
        [receipt.operationId],
      )
    ).rows;
    assert.equal(auditChange.length, 1);
    assert.equal(auditChange[0].metadata.beforeBani, 0);
    assert.equal(auditChange[0].metadata.afterBani, 12000);
    const allocationId = (
      await pg.query(
        'select id from membership_allocations where obligation_id=$1 and not reversed',
        [obligationId],
      )
    ).rows[0].id;
    const reversal = await call(client, 'cotizatie_stornare', {
      allocationId,
      note: 'Test',
      requestKey: key(),
    });
    assert.equal(reversal.status, 'pending');
    assert(!(await other.account({ ...input, id: reversal.operationId })).ok);
    assert.deepEqual(await entries(), [{ amount_bani: 12000 }]);
    if (browser) {
      const context = await browser.newContext({
        viewport: { width: 375, height: 760 },
        serviceWorkers: 'block',
      });
      await context.addCookies([
        {
          name: 'scoutscluj_session',
          value: admin.cookie.split('=')[1],
          url: origin,
        },
      ]);
      const tab = await context.newPage();
      tab.setDefaultTimeout(10000);
      await tab.goto(reversal.confirmationUrl);
      await tab.getByText('Membru sintetic', { exact: true }).waitFor();
      assert(
        await tab.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await tab.getByRole('button', { name: 'Confirm acțiunea' }).click();
      await tab
        .getByText('Acțiunea a fost înregistrată.')
        .waitFor()
        .catch(async (e) => {
          console.error((await tab.locator('body').innerText()).slice(-500));
          throw e;
        });
      await tab.setViewportSize({ width: 1280, height: 850 });
      await tab.goto(origin + '/profile/mcp');
      await tab
        .getByRole('button', { name: 'Revocă accesul' })
        .first()
        .waitFor();
      const challenge = createHash('sha256').update(key()).digest('base64url');
      callbackServer = require('node:http').createServer((_request, response) =>
        response.end('Callback primit'),
      );
      await new Promise((resolve) =>
        callbackServer.listen(36548, '127.0.0.1', resolve),
      );
      await tab.goto(
        resource +
          '/oauth/authorize?' +
          new URLSearchParams({
            response_type: 'code',
            resource,
            client_id,
            redirect_uri,
            code_challenge: challenge,
            code_challenge_method: 'S256',
            scope: 'resurse.read',
          }),
      );
      await tab.getByRole('button', { name: 'Doar citire' }).waitFor();
      assert.equal(
        await tab.getByRole('button', { name: 'Citire și modificare' }).count(),
        0,
      );
      await tab.getByRole('button', { name: 'Doar citire' }).click();
      await tab.waitForURL(callback + '**');
      assert(new URL(tab.url()).searchParams.has('code'));
      console.log(
        'PASS SvelteKit mobile confirmation, profile and OAuth consent',
      );
    } else {
      assert.equal(
        (
          await result(
            await admin.account({ ...input, id: reversal.operationId }),
          )
        ).status,
        'done',
      );
    }
    assert.deepEqual(await entries(), []);
    const reapplied = await call(client, 'cotizatie_alocare', {
      obligationId,
      receiptId: receipt.result.id,
      amountBani: 12000,
      note: 'Test',
      requestKey: key(),
    });
    assert.equal(reapplied.status, 'done');
    assert.deepEqual(await entries(), [{ amount_bani: 12000 }]);
    assert(
      (
        await client.callTool({
          name: 'cotizatie_verifica_oncr',
          arguments: { obligationId, requestKey: key() },
        })
      ).isError,
    );
    assert.equal(checks, 1);
    const records = async (view) =>
      (await call(client, 'cotizatii', { view, periodId: actualPeriod })).items;
    const member = async () =>
      (await records('obligations')).find((o) => o.id === obligationId);
    const first = await member();
    assert.equal(first.admissionPaid, false);
    assert.equal(first.admissionExpectedBani, 5500);
    assert(!('orgoUserId' in first));
    const part = { obligationId, amountBani: 2500, expectedBani: 5000 };
    const transfer = {
      amountBani: 5000,
      receivedOn: '2031-02-02',
      reference: key(),
      note: 'Tarif istoric test',
      admissions: [part],
      requestKey: key(),
    };
    const assertAdmissionRejected = async (name, args) =>
      assert(
        (
          await client.callTool({
            name,
            arguments: { ...args, requestKey: key() },
          })
        ).isError,
      );
    await assertAdmissionRejected('adeziune_incasare', {
      ...transfer,
      admissions: [part, part],
    });
    const incoming = await call(client, 'adeziune_incasare', transfer);
    assert.equal(incoming.status, 'done');
    assert.equal(
      (await call(client, 'adeziune_incasare', transfer)).operationId,
      incoming.operationId,
    );
    await assertAdmissionRejected('adeziune_incasare', transfer);
    assert.equal((await member()).admissionReceivedBani, 2500);
    const bank = (await records('receipts')).find(
      (r) =>
        r.method === 'bank' &&
        r.amountBani === 5000 &&
        r.availableBani === 2500,
    );
    assert.equal(bank.admissionBani, 2500);
    assert(!('reference' in bank));
    assert.equal((await member()).admissionPaid, false);
    const rest = {
      ...part,
      receiptId: bank.id,
      note: 'Test',
      requestKey: key(),
    };
    await assertAdmissionRejected('adeziune_alocare', {
      ...rest,
      amountBani: 2501,
    });
    const applied = await call(client, 'adeziune_alocare', rest);
    assert.equal(applied.status, 'done');
    const settled = await member();
    assert.equal(settled.admissionPaid, true);
    assert.equal(settled.admissionReceivedBani, 5000);
    assert.equal(settled.paidBani, 12000);
    assert.equal(
      (await records('receipts')).find((r) => r.id === bank.id).availableBani,
      0,
    );
    await assertAdmissionRejected('adeziune_incasare', {
      ...transfer,
      reference: key(),
    });
    const events = (
      await pg.query(
        "select action,metadata from app_audit_entries where entity_id=$1 and entity_type='MCP' order by id",
        [receipt.operationId],
      )
    ).rows;
    assert.deepEqual(
      events.map((x) => x.action),
      ['mcp.started', 'mcp.done'],
    );
    assert.doesNotMatch(
      JSON.stringify(events),
      /amountBani|note|reference|Membru sintetic/,
    );
    {
      const cycle = key(),
        bank = key(),
        source = key(),
        dest = key(),
        card = key(),
        wire = key(),
        checkout = key(),
        cardAllocation = key(),
        wireAllocation = key();
      const orgo = 200000000 + admin.id * 3;
      const previous = (
        await pg.query(
          'update membership_periods set active=false where active returning id',
        )
      ).rows;
      await pg.query(
        `insert into membership_periods(id,name,starts_on,ends_on,prices,active,created_at)
         values($1,$2,'2033-09-01','2034-08-31',$3,true,now())`,
        [
          cycle,
          key(),
          {
            normal: { nationalBani: 15000, totalBani: 30500, baseBani: 30000 },
            fam2: { nationalBani: 7500, totalBani: 15500, baseBani: 15000 },
          },
        ],
      );
      for (const [i, id] of [bank, source, dest].entries()) {
        await pg.query(
          `insert into scout_members(id,orgo_id,name,status,profile,created_at,updated_at)
          values($1,$2,$3,'active','{}',now(),now())`,
          [key(), orgo + i, 'Test ' + i],
        );
        await pg.query(
          `insert into membership_obligations(id,period_id,orgo_user_id,member_name,plan,total_bani,national_bani,national_direct_bani,national_direct_evidence,review_state,verification_note,created_at)
          values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'test',now())`,
          [
            id,
            cycle,
            orgo + i,
            'Test ' + i,
            i === 2 ? 'fam2' : 'normal',
            i === 2 ? 15500 : 30500,
            i === 2 ? 7500 : 15000,
            i === 0 ? 15000 : 0,
            i === 0 ? '{}' : null,
            i === 1 ? 'national_overlap' : null,
          ],
        );
      }
      await pg.query(
        `insert into membership_checkouts(id,token_hash,period_id,obligation_id,identifier,identifier_kind,plan,amount_bani,provider,environment,state,terms_version,terms_accepted_at,created_at)
        values ($1,$2,$3,$4,'test','orgo','normal',30500,'netopia','sandbox','succeeded','test',now(),now())`,
        [checkout, key(), cycle, source],
      );
      for (const [id, method, amt, allocation, obligation] of [
        [wire, 'bank', 15500, wireAllocation, bank],
        [card, 'card', 30500, cardAllocation, source],
      ]) {
        await pg.query(
          `insert into membership_receipts(id,period_id,checkout_id,amount_bani,method,received_on,note,reference,created_at)
          values ($1,$2,$3,$4,$5,'2033-11-08','test',$6,now())`,
          [id, cycle, id === card ? checkout : null, amt, method, key()],
        );
        await pg.query(
          `insert into membership_allocations(id,receipt_id,obligation_id,amount_bani,note,created_at)
          values ($1,$2,$3,$4,'test',now())`,
          [allocation, id, obligation, amt],
        );
      }
      const national = mod.get(OrgoNationalService);
      const original = national.inspect;
      let verified = false;
      national.inspect = async (actor, target, delegated) => {
        assert.equal(actor, admin.id);
        assert.equal(delegated, false);
        const paid = target.orgoUserId === orgo + 1 && verified;
        return {
          state: paid ? 'synced' : 'unknown',
          evidence: {
            intervalId: '2033-10-01_2034-09-30',
            currency: 'RON',
            reason: paid ? 'paid' : 'unpaid',
            orgoPaidBani: paid ? 15000 : 0,
            orgoDueBani: paid ? 0 : target.amountBani,
          },
        };
      };
      const correct = 'cotizatie_corectie_extras',
        split = 'cotizatie_imparte_excedent';
      const correction = {
        obligationId: bank,
        receiptId: wire,
        allocationId: wireAllocation,
        expectedReceivedOn: '2033-11-08',
        receivedOn: '2033-11-09',
        expectedAmountBani: 15500,
        amountBani: 15000,
        note: 'Test',
        requestKey: key(),
      };
      const share = {
        obligationId: source,
        receiptId: card,
        allocationId: cardAllocation,
        targetObligationId: dest,
        amountBani: 15000,
        note: 'Test',
        requestKey: key(),
      };
      const blocked = async (name, args) =>
        assert.equal(
          (await call(client, name, { ...args, requestKey: key() })).status,
          'failed',
        );
      await blocked(correct, { ...correction, amountBani: 14500 });
      await blocked(correct, {
        ...correction,
        expectedReceivedOn: '2033-11-09',
      });
      await blocked(split, share);
      verified = true;
      await blocked(split, { ...share, targetObligationId: bank });
      for (const [name, args] of [
        [correct, correction],
        [split, share],
      ]) {
        const op = await call(client, name, args);
        assert.equal(op.status, 'done', name);
        assert.equal(op.result.id, args.receiptId);
        assert.equal(
          (await call(client, name, args)).operationId,
          op.operationId,
        );
        await blocked(name, args);
        const events = (
          await pg.query(
            "select metadata from app_audit_entries where entity_id=$1 and metadata->>'mcpOperationId'=$2",
            [args.receiptId, op.operationId],
          )
        ).rows;
        assert.equal(events.length, 1);
        assert.equal(
          events[0].metadata.before.allocatedBani,
          name === correct ? 15500 : 30500,
        );
        assert.equal(
          events[0].metadata.after.allocatedBani,
          name === correct ? 15000 : 15500,
        );
      }
      assert.deepEqual(
        (
          await pg.query(
            'select id,amount_bani,received_on from membership_receipts where period_id=$1 order by method',
            [cycle],
          )
        ).rows,
        [
          { id: wire, amount_bani: 15000, received_on: '2033-11-09' },
          { id: card, amount_bani: 30500, received_on: '2033-11-08' },
        ],
      );
      assert.deepEqual(
        (
          await pg.query(
            `select o.total_bani,o.national_direct_bani,a.amount_bani,a.receipt_id,o.review_state
        from membership_obligations o join membership_allocations a on a.obligation_id=o.id and not a.reversed
        where o.period_id=$1 order by o.orgo_user_id`,
            [cycle],
          )
        ).rows,
        [
          {
            total_bani: 30000,
            national_direct_bani: 15000,
            amount_bani: 15000,
            receipt_id: wire,
            review_state: null,
          },
          {
            total_bani: 30500,
            national_direct_bani: 15000,
            amount_bani: 15500,
            receipt_id: card,
            review_state: null,
          },
          {
            total_bani: 15000,
            national_direct_bani: 0,
            amount_bani: 15000,
            receipt_id: card,
            review_state: null,
          },
        ],
      );
      national.inspect = original;
      await pg.query('update membership_periods set active=false where id=$1', [
        cycle,
      ]);
      for (const { id } of previous)
        await pg.query(
          'update membership_periods set active=true where id=$1',
          [id],
        );
    }
    const changed = await prepare();
    const wrongClient = await post(
      '/account',
      { ...input, id: changed.operationId },
      {
        cookie: admin.cookie,
        origin: 'https://invalid.example',
        'x-mcp-account': '1',
      },
    );
    assert.equal(wrongClient.status, 403);
    const sameUser = await connect(admin.account, 'read');
    const companion = await open(sameUser.tokens.access_token);
    assert(
      (
        await companion.callTool({
          name: 'operatie_stare',
          arguments: { operationId: changed.operationId },
        })
      ).isError,
    );
    await pg.query("update users set roles='{}' where id=$1", [admin.id]);
    assert(!(await admin.account({ ...input, id: changed.operationId })).ok);
    assert(
      !(await client.listTools()).tools.some(
        (t) => t.name === 'inventar_adauga',
      ),
    );
    const rotated = await result(
      await token({
        grant_type: 'refresh_token',
        refresh_token: read.tokens.refresh_token,
      }),
    );
    assert.equal(
      (
        await token({
          grant_type: 'refresh_token',
          refresh_token: read.tokens.refresh_token,
        })
      ).status,
      400,
    );
    assert.equal(
      (await call(await open(rotated.access_token), 'profil')).id,
      other.id,
    );
    await result(await admin.account({ action: 'revoke', id: grant.id }));
    assert.equal(
      (
        await post(
          '',
          {},
          { authorization: 'Bearer ' + grant.tokens.access_token },
        )
      ).status,
      401,
    );
    assert(!(await admin.account({ ...input, id: changed.operationId })).ok);
    assert.equal((await call(companion, 'profil')).id, admin.id);
    await pg.query('update users set member_access_disabled=true where id=$1', [
      other.id,
    ]);
    assert.equal(
      (await post('', {}, { authorization: 'Bearer ' + rotated.access_token }))
        .status,
      401,
    );
    console.log(
      'PASS OAuth, SDK, scoped reads and writes, confirmation, concurrency, refresh, revocation and suspension',
    );
  } finally {
    await Promise.allSettled(clients.map((c) => c.close()));
    callbackServer?.close();
    await browser?.close();
    await app.close();
    await pg.end();
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
