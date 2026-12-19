import {
  CanActivate,
  ExecutionContext,
  Injectable,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '../../users/entities/user-role.enum';
import { RequestWithUser } from '../auth.types';
import { COUNCIL_ACCESS_KEY } from '../operational-access';
import { ROLES_KEY } from '../decorators/roles.decorator';

const IMPLIED_ROLES: Record<UserRole, UserRole[]> = {
  [UserRole.Moderator]: [UserRole.Moderator],
  [UserRole.Admin]: [UserRole.Admin, UserRole.Moderator],
  [UserRole.FinanceManager]: [UserRole.FinanceManager],
  [UserRole.SuperAdmin]: [
    UserRole.SuperAdmin,
    UserRole.Admin,
    UserRole.Moderator,
    UserRole.FinanceManager,
  ],
};

export const hasRole = (roles: UserRole[], required: UserRole) =>
  roles.some((role) => IMPLIED_ROLES[role]?.includes(required));

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext) {
    const requiredRoles = this.reflector.getAllAndOverride<UserRole[]>(
      ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!requiredRoles?.length) {
      return true;
    }

    const request = context.switchToHttp().getRequest<RequestWithUser>();
    const userRoles = request.user?.roles ?? [];
    if (
      request.user?.councilMember &&
      this.reflector.getAllAndOverride<boolean>(COUNCIL_ACCESS_KEY, [
        context.getHandler(),
        context.getClass(),
      ])
    )
      return true;

    if (!requiredRoles.some((required) => hasRole(userRoles, required))) {
      throw new ForbiddenException('Insufficient role.');
    }

    return true;
  }
}
