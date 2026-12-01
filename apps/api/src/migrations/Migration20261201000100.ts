import { Migration } from '@mikro-orm/migrations';

export class Migration20261201000100 extends Migration {
  override up(): void {
    this.addSql(`alter table scout_members
      add column local_access_enabled boolean not null default false,
      add column local_access_granted_at timestamptz null,
      add column local_access_granted_by integer null references users(id),
      add column local_access_reason text null;`);
    this
      .addSql(`alter table scout_members add constraint scout_members_local_access_identity
      check (not local_access_enabled or (orgo_id is not null and local_access_granted_at is not null and local_access_granted_by is not null));`);
  }
  override down(): void {
    this.addSql(`alter table scout_members
      drop constraint scout_members_local_access_identity,
      drop column local_access_enabled,
      drop column local_access_granted_at,
      drop column local_access_granted_by,
      drop column local_access_reason;`);
  }
}
