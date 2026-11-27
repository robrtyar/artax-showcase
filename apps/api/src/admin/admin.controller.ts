import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { changePayoutAccountSchema, type ChangePayoutAccount } from '@artax/shared';
import { ApplicationStatus } from '@prisma/client';
import { z } from 'zod';

import { ClientIp, CurrentUser, Roles, type RequestUser } from '../auth/auth.types';
import { AuditService } from '../common/audit.service';
import { zodBody } from '../common/zod.pipe';
import { DriversService } from '../drivers/drivers.service';
import { FleetService } from '../fleet/fleet.service';
import { SettingsService } from '../settings/settings.service';
import { AdminService } from './admin.service';

@Controller('admin')
@Roles('OPERATOR', 'PARK_OWNER')
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly drivers: DriversService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly fleet: FleetService,
  ) {}

  private actor(user: RequestUser, ip?: string) {
    return { id: user.sub, name: user.name ?? user.sub, ip };
  }

  // ── Регистрации и привязки ─────────────────────────────────────────────────

  @Get('applications')
  async applications(@Query('status') status?: string) {
    const parsed =
      status && status in ApplicationStatus ? (status as ApplicationStatus) : ApplicationStatus.PENDING;
    return this.admin.listApplications(parsed);
  }

  @Post('applications/:id/call-confirmed')
  async callConfirmed(@Param('id') id: string, @CurrentUser() u: RequestUser, @ClientIp() ip?: string) {
    await this.admin.markCallConfirmed(id, this.actor(u, ip));
    return { ok: true as const };
  }

  @Post('applications/:id/approve')
  async approve(
    @Param('id') id: string,
    @CurrentUser() u: RequestUser,
    @Body(zodBody(z.object({ fleetDriverId: z.string().trim().optional(), workRuleId: z.string().trim().optional() })))
    body: { fleetDriverId?: string; workRuleId?: string },
    @ClientIp() ip?: string,
  ) {
    return this.admin.approveRegistration(id, this.actor(u, ip), {
      fleetDriverId: body.fleetDriverId || undefined,
      workRuleId: body.workRuleId || undefined,
    });
  }

  @Post('applications/:id/needs-fix')
  async needsFix(
    @Param('id') id: string,
    @CurrentUser() u: RequestUser,
    @Body(zodBody(z.object({ reason: z.string().trim().min(3).max(500) }))) body: { reason: string },
    @ClientIp() ip?: string,
  ) {
    await this.admin.requestFix(id, body.reason, this.actor(u, ip));
    return { ok: true as const };
  }

  @Post('applications/:id/approve-link')
  async approveLink(
    @Param('id') id: string,
    @CurrentUser() u: RequestUser,
    @Body(zodBody(z.object({ driverId: z.string() }))) body: { driverId: string },
    @ClientIp() ip?: string,
  ) {
    await this.admin.approveTelegramLink(id, body.driverId, this.actor(u, ip));
    return { ok: true as const };
  }

  // ── Водители ───────────────────────────────────────────────────────────────

  @Get('drivers')
  async driversList(@Query('q') q = '') {
    return this.admin.searchDrivers(q);
  }

  /** Номер для входа — по звонку, с комментарием. phone: null убирает его. */
  @Post('drivers/:id/login-phone')
  async setLoginPhone(
    @Param('id') id: string,
    @CurrentUser() u: RequestUser,
    @Body(zodBody(z.object({ phone: z.string().trim().max(20).nullable(), comment: z.string().trim().min(3).max(500) })))
    body: { phone: string | null; comment: string },
    @ClientIp() ip?: string,
  ) {
    return this.admin.setLoginPhone(id, body.phone || null, body.comment, this.actor(u, ip));
  }

  /** Смена реквизитов по звонку. Комментарий обязателен (раздел 9 ТЗ). */
  @Post('drivers/payout-account')
  async changeAccount(
    @CurrentUser() u: RequestUser,
    @Body(zodBody(changePayoutAccountSchema)) body: ChangePayoutAccount,
    @ClientIp() ip?: string,
  ) {
    return this.drivers.changePayoutAccount({
      driverId: body.driverId,
      account: body.idramAccount,
      comment: body.comment,
      admin: { id: u.sub, name: u.name ?? u.sub },
      ip,
    });
  }

  // ── Журнал ─────────────────────────────────────────────────────────────────

  @Get('audit')
  async auditLog(
    @Query('action') action?: string,
    @Query('entityId') entityId?: string,
    @Query('limit') limit?: string,
  ) {
    return this.admin.listAudit({ action, entityId, limit: limit ? Number(limit) : undefined });
  }

  /** Проверка целостности журнала: цепочка хэшей должна сходиться. */
  @Get('audit/verify')
  @Roles('PARK_OWNER')
  async auditVerify() {
    return this.audit.verifyChain();
  }

  // ── Настройки ──────────────────────────────────────────────────────────────

  @Get('settings')
  async settingsList() {
    return this.settings.listForAdmin();
  }

  @Post('settings')
  async settingsSet(
    @CurrentUser() u: RequestUser,
    @Body(zodBody(z.object({ key: z.string(), value: z.unknown() })))
    body: { key: string; value: unknown },
    @ClientIp() ip?: string,
  ) {
    await this.settings.set({
      key: body.key,
      value: body.value,
      adminId: u.sub,
      adminName: u.name ?? u.sub,
      isOwner: u.adminRole === 'PARK_OWNER',
      ip,
    });
    return { ok: true as const };
  }

  // ── Fleet ──────────────────────────────────────────────────────────────────

  /**
   * Отчёт «что из Fleet API доступно на нашем ключе» — первый этап разработки
   * по ТЗ. Результат можно открыть в админке и приложить к отчёту.
   */
  /**
   * Условия работы из Fleet и ставки комиссии по ним. Ставку API не отдаёт —
   * её проставляет владелец парка, и от неё считается реферальный бонус.
   */
  @Get('work-rules')
  async workRules() {
    return this.fleet.listWorkRules();
  }

  @Post('work-rules/sync')
  async syncWorkRules() {
    return this.fleet.syncWorkRules();
  }

  @Post('work-rules/:id/commission')
  @Roles('PARK_OWNER')
  async setWorkRuleCommission(
    @Param('id') id: string,
    @CurrentUser() u: RequestUser,
    @Body(zodBody(z.object({ commissionBp: z.number().int().min(0).max(10_000).nullable() })))
    body: { commissionBp: number | null },
    @ClientIp() ip?: string,
  ) {
    await this.fleet.setWorkRuleCommission({
      workRuleId: id,
      commissionBp: body.commissionBp,
      admin: { id: u.sub, name: u.name ?? u.sub, ip },
    });
    return { ok: true as const };
  }

  @Get('fleet/capabilities')
  @Roles('PARK_OWNER')
  async fleetCapabilities() {
    return {
      provider: this.fleet.providerName,
      minutesSinceLastSuccess: await this.fleet.minutesSinceLastSuccess(),
      capabilities: await this.fleet.probeCapabilities(),
    };
  }
}
