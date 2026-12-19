import { Injectable, ForbiddenException } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Router, json, urlencoded, type Response } from 'express';
import type {
  OAuthServerProvider,
  AuthorizationParams,
} from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';
import {
  authorizationHandler,
  redirectUriMatches,
} from '@modelcontextprotocol/sdk/server/auth/handlers/authorize.js';
import { tokenHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/token.js';
import { revocationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/revoke.js';
import {
  InvalidGrantError,
  InvalidRequestError,
  InvalidTokenError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { z } from 'zod';
import { McpAccess, hash, secret, scopes } from './mcp-access';

export const flowCookie = 'scouts_mcp_flow';
const lifetime = 3600;
const fingerprint = (s: string) =>
  /^[a-zA-Z0-9_-]{43}$/.test(s) ? hash(s) : 'invalid';

@Injectable()
export class McpOAuth implements OAuthServerProvider {
  constructor(private readonly db: McpAccess) {}
  get clientsStore() {
    return {
      getClient: (id: string) => {
        const client = this.db.clients.find((c) => c.id === id);
        if (!client) return undefined;
        return {
          client_id: id,
          client_name: client.name,
          redirect_uris: [client.redirect],
          token_endpoint_auth_method: 'none' as const,
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
        };
      },
    };
  }
  async authorize(
    client: OAuthClientInformationFull,
    p: AuthorizationParams,
    res: Response,
  ) {
    if (
      p.resource?.href !== this.db.resource ||
      !/^[\w-]{43}$/.test(p.codeChallenge) ||
      (p.state?.length ?? 0) > 1024 ||
      p.scopes?.some((s) => !scopes.includes(s)) ||
      (p.scopes?.includes(scopes[1]) && !p.scopes.includes(scopes[0]))
    )
      throw new InvalidRequestError('Invalid resource, challenge or scope');
    const browser = secret();
    const scope =
      !p.scopes?.length || p.scopes.includes(scopes[1])
        ? scopes.join(' ')
        : scopes[0];
    await this.db.sql(
      `insert into mcp_grants(id,client,resource,redirect_uri,scope,challenge,state,browser,expires)
      values(?,?,?,?,?,?,?,?,now()+interval '10 minutes')`,
      [
        randomUUID(),
        client.client_id,
        this.db.resource,
        p.redirectUri,
        scope,
        p.codeChallenge,
        p.state ?? null,
        hash(browser),
      ],
    );
    res.cookie(flowCookie, browser, {
      httpOnly: true,
      secure: this.db.origin.startsWith('https:'),
      sameSite: 'lax',
      path: '/profile/mcp',
      maxAge: 600000,
    });
    res.redirect(303, this.db.origin + '/profile/mcp?connect=1');
  }
  async preview(browser: string) {
    const [row] = await this.db.sql(
      'select client,redirect_uri,scope,id from mcp_grants where browser=? and resource=? and expires>now()',
      [fingerprint(browser), this.db.resource],
    );
    const client = this.db.clients.find((c) => c.id === row?.client);
    if (!client || !redirectUriMatches(row.redirect_uri, client.redirect))
      throw new ForbiddenException();
    return {
      id: row.id,
      name: client.name,
      destination: new URL(row.redirect_uri).origin,
      write: row.scope.includes(scopes[1]),
    };
  }
  async decide(
    browser: string,
    id: string,
    actor: number,
    choice: 'deny' | 'read' | 'write',
  ) {
    const preview = await this.preview(browser);
    if (preview.id !== id || (choice === 'write' && !preview.write))
      throw new ForbiddenException();
    const code = secret();
    const [row] = await this.db.sql(
      `update mcp_grants set browser=null,actor=?,scope=?,code=?,expires=now()+interval '90 seconds'
      where browser=? and id=? and expires>now() returning redirect_uri,state`,
      [
        actor,
        choice === 'write' ? scopes.join(' ') : scopes[0],
        choice === 'deny' ? null : hash(code),
        fingerprint(browser),
        id,
      ],
    );
    if (!row) throw new ForbiddenException();
    const url = new URL(row.redirect_uri);
    if (row.state) url.searchParams.set('state', row.state);
    url.searchParams.set('iss', this.db.origin);
    if (choice === 'deny') url.searchParams.set('error', 'access_denied');
    else url.searchParams.set('code', code);
    return { redirect: url.href };
  }
  async challengeForAuthorizationCode(
    client: OAuthClientInformationFull,
    code: string,
  ) {
    const [row] = await this.db.sql<{ challenge: string }>(
      'select challenge from mcp_grants where code=? and client=? and expires>now()',
      [fingerprint(code), client.client_id],
    );
    if (!row) throw new InvalidGrantError('Invalid grant');
    return row.challenge;
  }
  exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    code: string,
    _verifier?: string,
    redirect?: string,
    resource?: URL,
  ) {
    if (!redirect || resource?.href !== this.db.resource)
      throw new InvalidGrantError('Invalid grant');
    return this.issue(client.client_id, code, redirect);
  }
  exchangeRefreshToken(
    client: OAuthClientInformationFull,
    token: string,
    requested?: string[],
    resource?: URL,
  ) {
    if (resource && resource.href !== this.db.resource)
      throw new InvalidGrantError('Invalid grant');
    return this.issue(client.client_id, token, undefined, requested);
  }
  private async issue(
    client: string,
    credential: string,
    redirect?: string,
    requested?: string[],
  ) {
    const access = secret(),
      refresh = secret();
    const [grant] = await this.db.sql(
      `update mcp_grants set code=null,state=null,challenge=null,access_hash=?,refresh_hash=?,access_until=now()+interval '1 hour'
      ${redirect ? ",expires=now()+interval '30 days'" : ''}
      where client=? and resource=? and expires>now() and ${redirect ? 'code=? and redirect_uri=?' : 'refresh_hash=?'}
      ${requested?.length ? 'and scope=?' : ''} returning scope`,
      [
        hash(access),
        hash(refresh),
        client,
        this.db.resource,
        fingerprint(credential),
        ...(redirect ? [redirect] : []),
        ...(requested?.length ? [requested.join(' ')] : []),
      ],
    );
    if (!grant) throw new InvalidGrantError('Invalid grant');
    return {
      access_token: access,
      refresh_token: refresh,
      token_type: 'Bearer',
      scope: grant.scope,
      expires_in: lifetime,
    };
  }
  async verifyAccessToken(token: string) {
    const [row] = await this.db.sql(
      `select id,actor,client,scope,redirect_uri from mcp_grants where access_hash=? and resource=? and expires>now() and access_until>now()`,
      [fingerprint(token), this.db.resource],
    );
    if (
      !row ||
      !this.db.clients.some(
        (c) =>
          c.id === row.client &&
          redirectUriMatches(row.redirect_uri, c.redirect),
      )
    )
      throw new InvalidTokenError('Invalid token');
    return {
      token,
      clientId: row.client,
      scopes: row.scope.split(' '),
      extra: { grant: row },
    };
  }
  async revokeToken(
    client: OAuthClientInformationFull,
    { token }: { token: string },
  ) {
    await this.db.sql(
      'delete from mcp_grants where client=? and (access_hash=? or refresh_hash=?)',
      [client.client_id, fingerprint(token), fingerprint(token)],
    );
  }
}

export function mountOAuth(app: INestApplication) {
  const db = app.get(McpAccess);
  if (!db.origin) return;
  const provider = app.get(McpOAuth),
    router = Router();
  const root = db.resource + '/oauth';
  router.use('/api/mcp/oauth', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.get('/.well-known/oauth-protected-resource/api/mcp', (_req, res) =>
    res.json({
      resource: db.resource,
      authorization_servers: [db.origin],
      scopes_supported: scopes,
      bearer_methods_supported: ['header'],
    }),
  );
  router.get('/.well-known/oauth-authorization-server', (_req, res) =>
    res.json({
      issuer: db.origin,
      authorization_response_iss_parameter_supported: true,
      authorization_endpoint: root + '/authorize',
      token_endpoint: root + '/token',
      registration_endpoint: root + '/register',
      revocation_endpoint: root + '/revoke',
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: scopes,
    }),
  );
  const oauth = Router();
  oauth.use(
    urlencoded({ extended: false, limit: '12kb' }),
    json({ limit: '12kb' }),
  );
  // Only preconfigured public clients. Registration is discovery of a pinned callback,
  // not permission for an arbitrary application to receive a member's tokens.
  oauth.post('/register', (req, res) => {
    const data = z
      .object({
        redirect_uris: z.tuple([z.url()]),
        token_endpoint_auth_method: z.literal('none').optional(),
      })
      .safeParse(req.body);
    const client =
      data.success &&
      db.clients.find((c) =>
        redirectUriMatches(data.data.redirect_uris[0], c.redirect),
      );
    if (!client || !data.success)
      return res.status(400).json({ error: 'invalid_redirect_uri' });
    return res.status(201).json({
      ...provider.clientsStore.getClient(client.id),
      redirect_uris: data.data.redirect_uris,
    });
  });
  const rateLimit = {
    max: 300,
    windowMs: 60000,
    validate: { xForwardedForHeader: false },
  };
  // The SDK redirects authorization errors itself. RFC 9207 requires the
  // issuer there too, in addition to the allow/deny redirects in decide().
  oauth.use(
    '/authorize',
    (_req, res, next) => {
      const location = res.location.bind(res);
      res.location = (address: string) => {
        const url = new URL(address);
        if (url.searchParams.has('error'))
          url.searchParams.set('iss', db.origin);
        return location(url.href);
      };
      next();
    },
    authorizationHandler({ provider, rateLimit }),
  );
  oauth.use('/token', tokenHandler({ provider, rateLimit }));
  oauth.use('/revoke', revocationHandler({ provider, rateLimit }));
  router.use('/api/mcp/oauth', oauth);
  app.use(router);
}
