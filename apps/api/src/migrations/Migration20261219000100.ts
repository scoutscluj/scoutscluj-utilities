import { Migration } from '@mikro-orm/migrations';

export class Migration20261219000100 extends Migration {
  override up(): void {
    this.addSql(`create table mcp_grants (
      id uuid primary key, actor integer references users(id) on delete cascade,
      client text not null, resource text not null, redirect_uri text not null,
      scope text not null, challenge text, state text, browser text unique,
      code text unique, access_hash text unique, refresh_hash text unique,
      access_until timestamptz, expires timestamptz not null,
      created timestamptz not null default now()
    )`);
    this.addSql('create index mcp_grants_actor on mcp_grants(actor)');
    this.addSql(`create table mcp_operations (
      id uuid primary key, connection uuid not null references mcp_grants(id) on delete cascade,
      request_key text not null, tool text not null, fingerprint text not null,
      args jsonb, baseline text, result jsonb,
      status text not null check(status in ('pending','running','done','declined','failed','uncertain','expired')),
      created timestamptz not null default now(), unique(connection,request_key)
    )`);
    this.addSql(
      "create index mcp_pending on mcp_operations(created) where status in ('pending','running')",
    );
  }
  override down(): void {
    this.addSql('drop table mcp_operations, mcp_grants');
  }
}
