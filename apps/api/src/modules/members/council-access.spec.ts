jest.mock('./entities/member.entity', () => ({
  ScoutMember: 'member',
  ScoutAssignment: 'assignment',
}));
jest.mock('../users/entities/user.entity', () => ({ User: 'user' }));
jest.mock('../users/entities/orgo-connection.entity', () => ({
  OrgoConnection: 'connection',
}));
import { validOrganizationMandates } from './council-access';
import type { ScoutAssignment, ScoutMember } from './entities/member.entity';
import type { User } from '../users/entities/user.entity';
import { UserRole } from '../users/entities/user-role.enum';

describe('council mandate provenance', () => {
  const now = new Date('2026-11-30T12:00:00Z');
  const fixture = () => ({
    accounts: [
      { id: 1, roles: [UserRole.SuperAdmin] },
      { id: 2, roles: [], councilAdmin: true },
      { id: 3, roles: [] },
    ] as unknown as User[],
    members: [
      {
        id: 'council-member',
        accountId: 2,
        status: 'active',
        structureId: 'cluj',
      },
      {
        id: 'other-member',
        accountId: 3,
        status: 'active',
        structureId: 'cluj',
      },
    ] as ScoutMember[],
    assignments: [
      {
        id: 'council',
        memberId: 'council-member',
        role: 'council',
        actorId: 1,
      },
      {
        id: 'helper',
        memberId: 'other-member',
        role: 'helper',
        actorId: 2,
        parentAssignmentId: 'council',
      },
      {
        id: 'independent',
        memberId: 'other-member',
        role: 'chief',
        actorId: 1,
      },
    ] as ScoutAssignment[],
  });
  it.each(['expired', 'ended', 'disabled', 'inactive', 'issuer-revoked'])(
    'revokes %s council access and descendants without removing independent grants',
    (condition) => {
      const f = fixture();
      if (condition === 'expired') f.assignments[0].expiresAt = now;
      if (condition === 'ended') f.assignments[0].endedAt = now;
      if (condition === 'disabled') f.accounts[1].memberAccessDisabled = true;
      if (condition === 'inactive') f.members[0].status = 'withdrawn';
      if (condition === 'issuer-revoked') f.assignments[0].actorId = 3;
      expect(
        validOrganizationMandates(
          f.assignments,
          f.accounts,
          f.members,
          now,
        ).map((row) => row.id),
      ).toEqual(['independent']);
    },
  );
  it('accepts imported roots and legacy linked descendants without relying on a stale council flag', () => {
    const f = fixture();
    f.assignments[0].orgoRoleId = 17;
    f.assignments[0].actorId = 999;
    f.accounts[1].councilAdmin = false;
    expect(
      validOrganizationMandates(f.assignments, f.accounts, f.members, now),
    ).toHaveLength(3);
  });
  it('rejects cyclic mandate provenance', () => {
    const f = fixture();
    f.assignments[0].parentAssignmentId = 'helper';
    expect(
      validOrganizationMandates(f.assignments, f.accounts, f.members, now).map(
        (row) => row.id,
      ),
    ).toEqual(['independent']);
  });
});
