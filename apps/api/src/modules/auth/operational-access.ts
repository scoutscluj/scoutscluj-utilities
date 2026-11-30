import { SetMetadata } from '@nestjs/common';
import { UserRole } from '../users/entities/user-role.enum';
import type { CurrentUser } from '../users/users.types';

export const COUNCIL_ACCESS_KEY = 'councilOperationalAccess';
/** Opt in operational routes; technical account/role management stays restricted. */
export const CouncilOperationalAccess = () =>
  SetMetadata(COUNCIL_ACCESS_KEY, true);
export const hasOperationalAccess = (user: CurrentUser) =>
  user.councilMember === true || user.roles.includes(UserRole.SuperAdmin);
