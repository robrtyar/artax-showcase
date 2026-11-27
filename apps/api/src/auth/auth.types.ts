import { SetMetadata, createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Role } from '@artax/shared';

/** Что лежит в сессионном токене. Ничего секретного — только идентификаторы. */
export interface SessionPayload {
  sub: string;
  /** telegram — вход из мини-аппа, web — с сайта по коду от бота. */
  kind: 'telegram' | 'web' | 'admin';
  roles: Role[];
  /** Имя — чтобы в журнале было видно, кто именно совершил действие. */
  name?: string;
  /** Для админов: OPERATOR или PARK_OWNER. */
  adminRole?: 'OPERATOR' | 'PARK_OWNER';
}

export interface RequestUser extends SessionPayload {
  ip?: string;
}

export const IS_PUBLIC = 'isPublic';
/** Эндпоинт без сессии: вход, вебхуки, проверка живости. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

export const ROLES_KEY = 'roles';
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);

export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): RequestUser => {
  const req = ctx.switchToHttp().getRequest();
  return req.user as RequestUser;
});

export const ClientIp = createParamDecorator((_data: unknown, ctx: ExecutionContext): string | undefined => {
  const req = ctx.switchToHttp().getRequest();
  return (req.headers?.['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim() ?? req.ip;
});
