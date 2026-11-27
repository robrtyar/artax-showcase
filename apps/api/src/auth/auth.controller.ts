import { Body, Controller, Get, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  localeSchema,
  phoneSchema,
  registrationSchema,
  telegramAuthSchema,
  telegramLinkSchema,
  type AuthResponse,
  type Locale,
  type RegistrationRequest,
  type SessionUser,
  type TelegramAuthRequest,
  type TelegramLinkRequest,
} from '@artax/shared';
import { z } from 'zod';

import { zodBody } from '../common/zod.pipe';
import { AuthService } from './auth.service';
import { ClientIp, CurrentUser, Public, type RequestUser } from './auth.types';
import { WebLoginService } from './web-login.service';

const webPhoneSchema = z.object({ phone: z.string().trim().min(8).max(20) });
const webVerifySchema = z.object({ phone: z.string().trim().min(8).max(20), code: z.string().trim().min(4).max(10) });

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly webLogin: WebLoginService,
  ) {}

  /**
   * Сайт приложения: прислать код входа в Telegram. Ответ одинаковый,
   * есть номер у нас или нет. Частота ограничена и здесь, и в сервисе.
   */
  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  @Post('web/request-code')
  async webRequestCode(
    @Body(zodBody(webPhoneSchema)) body: { phone: string },
    @ClientIp() ip?: string,
  ): Promise<{ sent: true }> {
    return this.webLogin.requestCode(body.phone, ip);
  }

  /** Сайт приложения: вход по коду из Telegram. */
  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @Post('web/verify')
  async webVerify(
    @Body(zodBody(webVerifySchema)) body: { phone: string; code: string },
    @ClientIp() ip?: string,
  ): Promise<AuthResponse> {
    return this.webLogin.verify(body.phone, body.code, ip);
  }

  /** Сайт приложения: свежий токен с текущими правами. */
  @Post('refresh')
  async refresh(@CurrentUser() user: RequestUser): Promise<AuthResponse> {
    return this.webLogin.refresh(user.sub);
  }

  /** Вход по initData Telegram. Подпись проверяется на сервере. */
  @Public()
  @Post('telegram')
  async telegram(@Body(zodBody(telegramAuthSchema)) body: TelegramAuthRequest): Promise<AuthResponse> {
    return this.auth.authenticate(body.initData, body.startParam);
  }

  /** Текущее состояние: на какой экран пускать. */
  @Get('me')
  async me(@CurrentUser() user: RequestUser): Promise<SessionUser> {
    return this.auth.buildSessionUser(user.sub);
  }

  /**
   * «Да, я уже работаю в парке» — просим бота прислать кнопку «Поделиться
   * номером». Номер приходит от Telegram вместе с подтверждением, что он
   * принадлежит этому аккаунту; принимать его из формы нельзя — иначе
   * любой вписал бы чужой телефон и попал в чужой профиль.
   */
  @Post('request-phone')
  async requestPhone(@CurrentUser() user: RequestUser): Promise<{ sent: boolean }> {
    return this.auth.requestPhoneViaBot(user.sub);
  }

  /** Номер в парке другой — заявка оператору на привязку Telegram. */
  @Post('link-request')
  async linkRequest(
    @CurrentUser() user: RequestUser,
    @Body(zodBody(telegramLinkSchema)) body: TelegramLinkRequest,
  ): Promise<SessionUser> {
    return this.auth.requestTelegramLink(user.sub, body);
  }

  /** Марки и модели для анкеты: каталог плюс всё, что уже есть в машинах парка. */
  @Get('car-catalog')
  async carCatalog(): Promise<Array<{ brand: string; models: string[] }>> {
    return this.auth.carCatalog();
  }

  /** Анкета нового водителя. */
  @Post('registration')
  async registration(
    @CurrentUser() user: RequestUser,
    @Body(zodBody(registrationSchema)) body: RegistrationRequest,
  ): Promise<SessionUser> {
    return this.auth.submitRegistration(user.sub, body);
  }

  @Post('locale')
  async locale(
    @CurrentUser() user: RequestUser,
    @Body(zodBody(z.object({ locale: localeSchema }))) body: { locale: string },
  ): Promise<{ ok: true }> {
    await this.auth.setLocale(user.sub, body.locale as Locale);
    return { ok: true };
  }
}
