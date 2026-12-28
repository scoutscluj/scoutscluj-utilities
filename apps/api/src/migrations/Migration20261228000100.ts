import { Migration } from '@mikro-orm/migrations';

export class Migration20261228000100 extends Migration {
  override up(): void {
    this.addSql(`alter table scout_members
      add column superseded_by_id uuid references scout_members(id),
      add constraint superseded_member_inactive check
      (superseded_by_id is null or (id <> superseded_by_id and status <> 'active'))`);
  }
  override down(): void {
    this.addSql('alter table scout_members drop column superseded_by_id');
  }
}
