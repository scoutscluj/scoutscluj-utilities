import type { EntityManager } from '@mikro-orm/core';
import { User } from '../users/entities/user.entity';
import { UserRole } from '../users/entities/user-role.enum';
import { OrgoConnection } from '../users/entities/orgo-connection.entity';
import { ScoutAssignment, ScoutMember } from './entities/member.entity';
import { activeMandates } from './organization';
import { structureOf } from './member.types';

/** Retain mandate provenance, including descendants of legacy central grants. */
export function validOrganizationMandates(
  assignments: ScoutAssignment[],
  accounts: User[],
  members: ScoutMember[],
  now = new Date(),
) {
  const centralActors = new Set(
    accounts
      .filter(
        (account) =>
          !account.memberAccessDisabled &&
          (account.roles.includes(UserRole.SuperAdmin) ||
            (account.centralMemberAdmin &&
              account.roles.includes(UserRole.Admin) &&
              members.some(
                (member) =>
                  member.accountId === account.id &&
                  member.status === 'active' &&
                  structureOf(member) === 'cluj',
              ))),
      )
      .map((account) => account.id),
  );
  const validByTime = activeMandates(assignments, now);
  const valid = new Set<string>();
  let previousSize = -1;
  while (previousSize !== valid.size) {
    previousSize = valid.size;
    for (const mandate of validByTime) {
      if (valid.has(mandate.id)) continue;
      if (mandate.parentAssignmentId) {
        if (!valid.has(mandate.parentAssignmentId)) continue;
      } else if (
        mandate.role !== 'beneficiary' &&
        mandate.orgoRoleId == null &&
        !centralActors.has(mandate.actorId)
      )
        continue;
      if (mandate.role === 'council') {
        const member = members.find(
          (row) =>
            row.id === mandate.memberId &&
            row.status === 'active' &&
            structureOf(row) === 'cluj',
        );
        if (
          !member?.accountId ||
          !accounts.some(
            (account) =>
              account.id === member.accountId && !account.memberAccessDisabled,
          )
        )
          continue;
        centralActors.add(member.accountId);
      }
      valid.add(mandate.id);
    }
  }
  return validByTime.filter((mandate) => valid.has(mandate.id));
}

export async function hasCouncilAccess(tx: EntityManager, accountId: number) {
  const account = await tx.findOne(User, { id: accountId }, { refresh: true });
  if (!account || account.memberAccessDisabled) return false;
  const connection = await tx.findOne(OrgoConnection, { user: accountId });
  const member = await tx.findOne(
    ScoutMember,
    connection?.orgoUserId ? { orgoId: connection.orgoUserId } : { accountId },
  );
  if (!member || member.status !== 'active' || structureOf(member) !== 'cluj')
    return false;
  const assignments = await tx.find(ScoutAssignment, {});
  if (
    !assignments.some(
      (row) => row.memberId === member.id && row.role === 'council',
    )
  )
    return false;
  const accounts = await tx.find(User, {});
  const members = await tx.find(ScoutMember, {});
  return validOrganizationMandates(assignments, accounts, members).some(
    (row) => row.memberId === member.id && row.role === 'council',
  );
}
