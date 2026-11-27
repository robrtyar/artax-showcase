import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { DomainError, ErrorCode, type Role } from '@artax/shared';

import { PrismaService } from '../common/prisma.service';
import { IS_PUBLIC, ROLES_KEY, type SessionPayload } from './auth.types';

/** Как долго помним, что оператор активен, чтобы не ходить в базу на каждый запрос. */
const ADMIN_ACTIVE_CACHE_MS = 60_000;

/**
 * Сессия проверяется на каждом запросе. Водитель видит только свои данные,
 * владелец машины — только свои машины: это проверяется ещё и в сервисах,
 * guard лишь отсекает чужие и просроченные токены.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly adminActive = new Map<string, { active: boolean; at: number }>();

  constructor(
    private readonly jwt: JwtService,
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Вход в админку живёт долго (30 дней с продлением), поэтому отключённого
   * оператора не ждём до истечения токена: проверяем по базе, не чаще раза в минуту.
   */
  private async isAdminActive(adminId: string): Promise<boolean> {
    const cached = this.adminActive.get(adminId);
    if (cached && Date.now() - cached.at < ADMIN_ACTIVE_CACHE_MS) return cached.active;
    const admin = await this.prisma.adminUser.findUnique({ where: { id: adminId }, select: { isActive: true } });
    const active = Boolean(admin?.isActive);
    this.adminActive.set(adminId, { active, at: Date.now() });
    return active;
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (isPublic) return true;

    const req = ctx.switchToHttp().getRequest();
    const header = req.headers?.authorization as string | undefined;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) {
      throw new DomainError(ErrorCode.SESSION_EXPIRED, 'Нужен вход');
    }

    let payload: SessionPayload;
    try {
      payload = await this.jwt.verifyAsync<SessionPayload>(token);
    } catch {
      throw new DomainError(ErrorCode.SESSION_EXPIRED, 'Сессия истекла');
    }
    if (payload.kind === 'admin' && !(await this.isAdminActive(payload.sub))) {
      throw new DomainError(ErrorCode.SESSION_EXPIRED, 'Доступ отключён');
    }
    req.user = payload;

    const required = this.reflector.getAllAndOverride<Role[]>(ROLES_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (required?.length) {
      const ok = required.some((r) => payload.roles.includes(r));
      if (!ok) throw new DomainError(ErrorCode.FORBIDDEN, 'Недостаточно прав');
    }
    return true;
  }
}
