import type { EntityManager } from '@mikro-orm/postgresql';
import { ScoutMember } from './entities/member.entity';

function normalized(name: string) {
  return name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[\s-]+/g, ' ')
    .trim();
}

export function identityEvidence(a: ScoutMember, b: ScoutMember) {
  const sameName =
    !!normalized(a.name) && normalized(a.name) === normalized(b.name);
  const sameUnit = !!a.unitId && a.unitId === b.unitId;
  const sameBirth =
    a.birthDate && b.birthDate ? a.birthDate === b.birthDate : null;
  return {
    sameName,
    sameUnit,
    sameBirth,
    compatible:
      sameName &&
      sameBirth !== false &&
      (sameBirth || sameUnit) &&
      a.structureId === b.structureId,
  };
}

// Called under the directory lock. A match can hold activation for review,
// never authorize an account link, role transfer or payment by itself.
export async function activeTwin(tx: EntityManager, member: ScoutMember) {
  const card =
    typeof member.remote?.cardId === 'string'
      ? member.remote.cardId.trim()
      : '';
  if (!member.orgoId || (!member.birthDate && !card)) return false;
  const candidates = await tx.find(ScoutMember, {
    status: 'active',
    $or: [
      ...(member.birthDate ? [{ birthDate: member.birthDate }] : []),
      ...(card ? [{ remote: { cardId: card } }] : []),
    ],
    orgoId: { $ne: null },
  });
  return candidates.some(
    (other) =>
      other.orgoId !== member.orgoId &&
      identityEvidence(member, other).sameName,
  );
}
