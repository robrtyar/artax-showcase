import { Body, Controller, Post } from '@nestjs/common';
import { adminLoginSchema, type AdminLogin } from '@artax/shared';
import { z } from 'zod';

import { zodBody } from '../common/zod.pipe';
import { AdminAuthService } from './admin-auth.service';
import { ClientIp, CurrentUser, Public, type RequestUser } from './auth.types';

@Controller('admin/auth')
export class AdminAuthController {
  constructor(private readonly adminAuth: AdminAuthService) {}

  @Public()
  @Post('login')
  async login(@Body(zodBody(adminLoginSchema)) body: AdminLogin, @ClientIp() ip?: string) {
    return this.adminAuth.login(body, ip);
  }

  /** Продление входа — админка вызывает при открытии и раз в несколько часов. */
  @Post('refresh')
  async refresh(@CurrentUser() user: RequestUser) {
    return this.adminAuth.refresh(user.sub);
  }

  /** Привязка приложения-аутентификатора: выдаём секрет и ссылку для QR. */
  @Post('totp/setup')
  async totpSetup(@CurrentUser() user: RequestUser) {
    return this.adminAuth.startTotpSetup(user.sub);
  }

  @Post('totp/confirm')
  async totpConfirm(
    @CurrentUser() user: RequestUser,
    @Body(zodBody(z.object({ token: z.string().regex(/^[0-9]{6}$/) }))) body: { token: string },
  ) {
    await this.adminAuth.confirmTotpSetup(user.sub, body.token);
    return { ok: true as const };
  }
}
