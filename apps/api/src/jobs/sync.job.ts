import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

import { BonusesService } from '../bonuses/bonuses.service';
import { ENV, type AppEnv } from '../common/env';
import { PrismaService } from '../common/prisma.service';
import { DriversService } from '../drivers/drivers.service';
import { FleetService } from '../fleet/fleet.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PayoutsService } from '../payouts/payouts.service';
import { RaceService } from '../race/race.service';
import { RatingService } from '../rating/rating.service';
import { ReferralsService } from '../referrals/referrals.service';
import { RentService } from '../rent/rent.service';
import { SettingsService } from '../settings/settings.service';

/**
 * Фоновые задачи первого этапа:
 *  • обновление балансов из Fleet (интервал — в конфигурации);
 *  • сигнал владельцу парка, если Fleet молчит дольше порога (раздел 10 ТЗ);
 *  • закрытие выплат из средств парка, когда платформа снова доступна.
 *
 * Задачи рейтинга, аренды и рефералов добавятся на своих этапах.
 */
@Injectable()
export class SyncJob {
  private readonly logger = new Logger(SyncJob.name);
  private lastBalanceSync = 0;
  private lastWalletSync = 0;
  private lastOrderSync = 0;
  private lastClaimLink = 0;
  private running = false;

  constructor(
    @Inject(ENV) private readonly env: AppEnv,
    private readonly fleet: FleetService,
    private readonly payouts: PayoutsService,
    private readonly rent: RentService,
    private readonly referrals: ReferralsService,
    private readonly rating: RatingService,
    private readonly race: RaceService,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationsService,
    private readonly prisma: PrismaService,
    private readonly drivers: DriversService,
    private readonly bonuses: BonusesService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async tick(): Promise<void> {
    // Задачи не должны накладываться: один проход за раз.
    if (this.running) return;
    this.running = true;
    try {
      await this.syncBalancesIfDue();
      await this.syncWalletsIfDue();
      await this.alertIfFleetSilent();
      await this.settleParkFundsIfBack();
      await this.runRentTasks();
      // Сначала заказы, потом пересчёт приглашений — он считает по ним.
      await this.syncOrdersIfDue();
      await this.linkClaimsIfDue();
      await this.referrals.recalculateAll();
      // 1-го числа — накопленное за друзей уходит на баланс деньгами.
      await this.referrals.monthlyPayoutIfDue();
      await this.rating.finalizeDueWeeks();
      await this.runRaceTasks();
    } catch (e) {
      this.logger.error(`Сбой фоновой задачи: ${(e as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  private async syncBalancesIfDue(): Promise<void> {
    const intervalMs = this.env.FLEET_SYNC_INTERVAL_SEC * 1000;
    if (Date.now() - this.lastBalanceSync < intervalMs) return;
    this.lastBalanceSync = Date.now();

    const { updated } = await this.fleet.refreshAllBalances();
    if (updated > 0) this.logger.debug(`Обновлено балансов: ${updated}`);
  }

  /**
   * Водители и кошельки Idram из Fleet — раз в 5 минут, без ручного импорта.
   * Новичка завели во Fleet — через несколько минут он в приложении;
   * вписали кошелёк в комментарий — водитель может выводить деньги.
   */
  /** Связки по ссылкам, пойманным после первого входа, — раз в 5 минут. */
  private async linkClaimsIfDue(): Promise<void> {
    if (Date.now() - this.lastClaimLink < 5 * 60_000) return;
    this.lastClaimLink = Date.now();
    await this.referrals.linkPendingClaims();
  }

  /**
   * Раз в 10 минут: заказы из Fleet, бонусы по приглашениям, которые
   * не перечислились сразу, и учёт комиссий, съедающих бонусы на балансе.
   */
  private async syncOrdersIfDue(): Promise<void> {
    if (Date.now() - this.lastOrderSync < 10 * 60_000) return;
    this.lastOrderSync = Date.now();
    await this.fleet.syncOrders();
    await this.bonuses.transferPendingAuto();
    await this.bonuses.consumeHeldBonuses();
  }

  private async syncWalletsIfDue(): Promise<void> {
    if (Date.now() - this.lastWalletSync < 5 * 60_000) return;
    this.lastWalletSync = Date.now();

    try {
      const profiles = await this.fleet.listDriversIncludingCouriers();

      // Условия работы — до водителей: у новичка они должны найтись сразу,
      // иначе ставки комиссии у него не будет.
      await this.fleet.syncWorkRules().catch((e) =>
        this.logger.warn(`Условия работы из Fleet не обновились: ${(e as Error).message}`),
      );
      const d = await this.drivers.syncDriversFromFleet(profiles);
      if (d.created || d.updated) {
        this.logger.log(`Водители из Fleet: новых ${d.created}, обновлено ${d.updated}`);
      }

      const r = await this.drivers.syncWalletsFromFleet(profiles);
      if (r.added || r.replaced || r.revoked) {
        this.logger.log(`Кошельки из Fleet: новых ${r.added}, сменилось ${r.replaced}, убрано ${r.revoked}`);
      }
      if (r.skippedRevokes > 0) {
        this.logger.warn(
          `Fleet вернул ${r.skippedRevokes} профилей без кошелька, которые раньше его имели. ` +
            'Похоже на сбой ответа — отзыв не выполнен, проверьте комментарии во Fleet',
        );
      }
    } catch (e) {
      this.logger.warn(`Сверка кошельков с Fleet не удалась: ${(e as Error).message}`);
    }
  }

  /** «Fleet API не отвечает больше N минут» — уведомление владельцу парка. */
  private async alertIfFleetSilent(): Promise<void> {
    const thresholdMin = await this.settings.getNumber('fleet.alert_after_minutes');
    const state = await this.prisma.fleetSyncState.findUnique({ where: { key: 'balances' } });
    if (!state || state.consecutiveFailures === 0) return;

    const silentFor = state.lastSuccessAt
      ? Math.floor((Date.now() - state.lastSuccessAt.getTime()) / 60_000)
      : thresholdMin + 1;
    if (silentFor < thresholdMin) return;

    // Повторно не дёргаем: одно уведомление на один сбой.
    if (state.alertSentAt && state.lastSuccessAt && state.alertSentAt > state.lastSuccessAt) return;

    await this.notifications.notifyParkOwner('notifications.failureModeOn', { minutes: silentFor });
    await this.prisma.fleetSyncState.update({
      where: { key: 'balances' },
      data: { alertSentAt: new Date() },
    });
    this.logger.warn(`Fleet молчит ${silentFor} мин — владелец парка уведомлён`);
  }

  /**
   * Выплаты из средств парка списываются с баланса во Fleet, когда он снова
   * доступен (раздел 4 ТЗ). Пробуем, только если платформа отвечает.
   */
  /**
   * Аренда: начислить закончившиеся периоды, разослать напоминания и отметить
   * просрочку, довести до конца оплаты, оборвавшиеся на полпути.
   */
  private async runRentTasks(): Promise<void> {
    await this.rent.ensureInvoices();
    await this.rent.processDueDates();

    const { settled, failed } = await this.rent.settleUnfinishedPayments();
    if (settled > 0 || failed > 0) {
      this.logger.log(`Незавершённые оплаты аренды: закрыто ${settled}, не удалось ${failed}`);
    }
  }

  /**
   * Гонка месяца: подвести месяц, отобрать победителей и разослать
   * приглашения, а просроченные — передать следующим в очереди.
   */
  private async runRaceTasks(): Promise<void> {
    await this.rating.finalizeDueMonths();
    await this.race.expireInvites();

    const { invited } = await this.race.runSelection();
    if (invited > 0) this.logger.log(`Приглашений на гонку разослано: ${invited}`);
  }

  private async settleParkFundsIfBack(): Promise<void> {
    const state = await this.prisma.fleetSyncState.findUnique({ where: { key: 'balances' } });
    if (!state || state.consecutiveFailures > 0) return;

    const { settled, failed } = await this.payouts.settleParkFundsPayouts();
    if (settled > 0 || failed > 0) {
      this.logger.log(`Выплаты из средств парка: закрыто ${settled}, не удалось ${failed}`);
    }
  }
}
