import { Inject, Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { DomainError, ErrorCode, type AdminLogin } from '@artax/shared';
import { AdminRole, AuditActorType } from '@prisma/client';
import { authenticator } from 'otplib';
import * as bcrypt from 'bcryptjs';

import { ENV, type AppEnv } from '../common/env';
import { AuditAction, AuditService } from '../common/audit.service';
import { CryptoService } from '../common/crypto.service';
import { PrismaService } from '../common/prisma.service';
import type { SessionPayload } from './auth.types';

/**
 * Сколько живёт вход в админку. Продлевается сам при каждом открытии
 * (refresh), так что оператор не выходит, пока заходит хотя бы раз в месяц.
 * Отключённый оператор теряет доступ сразу — это проверяет AuthGuard.
 */
const ADMIN_SESSION_TTL = '30d';

/**
 * Вход в админку: почта, пароль и код из приложения-аутентификатора
 * (двухфакторная проверка, раздел 9 ТЗ).
 *
 * Пока второй фактор не настроен, вход разрешён без кода — но у оператора
 * висит требование его включить, и первый же вход это показывает.
 */
@Injectable()
export class AdminAuthService {
  private readonly logger = new Logger(AdminAuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    @Inject(ENV) private readonly env: AppEnv,
  ) {}

  async login(
    input: AdminLogin,
    ip?: string,
  ): Promise<{ token: string; needsTotpSetup: boolean; role: AdminRole; fullName: string }> {
    const admin = await this.prisma.adminUser.findUnique({ where: { email: input.email.toLowerCase() } });

    // Одинаковый ответ на «нет такого пользователя» и «неверный пароль»,
    // чтобы по ответу нельзя было подбирать существующие адреса.
    const passwordOk = admin ? await bcrypt.compare(input.password, admin.passwordHash) : false;
    if (!admin || !admin.isActive || !passwordOk) {
      throw new DomainError(ErrorCode.FORBIDDEN, 'Неверная почта или пароль');
    }

    const totpEnabled = Boolean(admin.totpEnabledAt && admin.totpSecretEncrypted);
    if (totpEnabled) {
      if (!input.totp) throw new DomainError(ErrorCode.FORBIDDEN, 'Нужен код из приложения-аутентификатора');
      const secret = this.crypto.decrypt(admin.totpSecretEncrypted as string);
      if (!authenticator.verify({ token: input.totp, secret })) {
        throw new DomainError(ErrorCode.FORBIDDEN, 'Код не подходит');
      }
    }

    await this.prisma.adminUser.update({ where: { id: admin.id }, data: { lastLoginAt: new Date() } });
    await this.audit.recordStandalone({
      actorType: AuditActorType.ADMIN,
      actorId: admin.id,
      actorName: admin.fullName,
      action: AuditAction.ADMIN_LOGIN,
      entityType: 'AdminUser',
      entityId: admin.id,
      summary: `Вход в админку: ${admin.email}`,
      ip: ip ?? null,
    });

    const token = await this.issue(admin);
    return { token, needsTotpSetup: !totpEnabled, role: admin.role, fullName: admin.fullName };
  }

  /**
   * Продление входа: новый токен ещё на 30 дней. Роль и имя берём из базы
   * заново — если их поменяли, это сразу подхватится.
   */
  async refresh(adminId: string): Promise<{ token: string; role: AdminRole; fullName: string }> {
    const admin = await this.prisma.adminUser.findUnique({ where: { id: adminId } });
    if (!admin || !admin.isActive) throw new DomainError(ErrorCode.SESSION_EXPIRED, 'Нужен вход');
    return { token: await this.issue(admin), role: admin.role, fullName: admin.fullName };
  }

  private issue(admin: { id: string; role: AdminRole; fullName: string }): Promise<string> {
    const payload: SessionPayload = {
      sub: admin.id,
      kind: 'admin',
      roles: [admin.role === AdminRole.PARK_OWNER ? 'PARK_OWNER' : 'OPERATOR'],
      name: admin.fullName,
      adminRole: admin.role,
    };
    return this.jwt.signAsync(payload, { expiresIn: ADMIN_SESSION_TTL });
  }

  /** Выдаёт секрет для привязки приложения-аутентификатора. */
  async startTotpSetup(adminId: string): Promise<{ secret: string; otpauthUrl: string }> {
    const admin = await this.prisma.adminUser.findUniqueOrThrow({ where: { id: adminId } });
    const secret = authenticator.generateSecret();
    await this.prisma.adminUser.update({
      where: { id: adminId },
      data: { totpSecretEncrypted: this.crypto.encrypt(secret), totpEnabledAt: null },
    });
    return {
      secret,
      otpauthUrl: authenticator.keyuri(admin.email, this.env.TOTP_ISSUER, secret),
    };
  }

  /** Подтверждение настройки: код должен сойтись, иначе второй фактор не включаем. */
  async confirmTotpSetup(adminId: string, token: string): Promise<void> {
    const admin = await this.prisma.adminUser.findUniqueOrThrow({ where: { id: adminId } });
    if (!admin.totpSecretEncrypted) {
      throw new DomainError(ErrorCode.CONFLICT, 'Сначала получите секрет');
    }
    const secret = this.crypto.decrypt(admin.totpSecretEncrypted);
    if (!authenticator.verify({ token, secret })) {
      throw new DomainError(ErrorCode.FORBIDDEN, 'Код не подходит');
    }
    await this.prisma.adminUser.update({
      where: { id: adminId },
      data: { totpEnabledAt: new Date() },
    });
  }

  static hashPassword(plain: string): string {
    return bcrypt.hashSync(plain, 12);
  }
}
