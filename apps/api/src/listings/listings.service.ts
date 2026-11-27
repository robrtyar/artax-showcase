import { Injectable } from '@nestjs/common';
import { DomainError, ErrorCode, type Listing, type ListingInput } from '@artax/shared';
import { AuditActorType, ListingStatus, Prisma } from '@prisma/client';

import { AuditAction, AuditService } from '../common/audit.service';
import { PrismaService } from '../common/prisma.service';
import { StorageService } from '../common/storage.service';

/** Месяц — и объявление уходит само. Иначе доска зарастает сданными машинами. */
const LIFETIME_DAYS = 30;

/** Больше пяти снимков никто не листает, а место и трафик они съедают. */
const MAX_PHOTOS = 5;

/** Сколько объявлений один человек держит открытыми одновременно. */
const MAX_OPEN_PER_AUTHOR = 5;

const withRelations = {
  photos: { orderBy: { sortOrder: 'asc' } },
  author: { select: { firstName: true, telegramUsername: true, driver: { select: { id: true } } } },
} satisfies Prisma.ListingInclude;

type ListingRow = Prisma.ListingGetPayload<{ include: typeof withRelations }>;

/**
 * Доска объявлений: парк даёт площадку, а не услугу.
 *
 * Ни денег, ни договоров, ни статусов сделки здесь нет — люди находят друг
 * друга и договариваются сами. Поэтому и правил немного: по объявлению должно
 * быть можно связаться, и чужое нельзя трогать.
 */
@Injectable()
export class ListingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
  ) {}

  async list(params: {
    kind: 'OFFER' | 'WANTED';
    viewerId: string;
    skip?: number;
    take?: number;
  }): Promise<{ items: Listing[]; total: number }> {
    const where: Prisma.ListingWhereInput = {
      kind: params.kind,
      status: ListingStatus.ACTIVE,
      expiresAt: { gt: new Date() },
    };

    const [rows, total] = await Promise.all([
      this.prisma.listing.findMany({
        where,
        include: withRelations,
        orderBy: { createdAt: 'desc' },
        skip: params.skip ?? 0,
        take: Math.min(params.take ?? 20, 50),
      }),
      this.prisma.listing.count({ where }),
    ]);

    return { items: rows.map((r) => this.toDto(r, params.viewerId)), total };
  }

  /** Свои объявления — включая закрытые и скрытые: автор должен их видеть. */
  async listMine(viewerId: string): Promise<Listing[]> {
    const rows = await this.prisma.listing.findMany({
      where: { authorId: viewerId },
      include: withRelations,
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((r) => this.toDto(r, viewerId));
  }

  async getById(id: string, viewerId: string): Promise<Listing> {
    const row = await this.reload(id);
    if (row.status !== ListingStatus.ACTIVE && row.authorId !== viewerId) {
      throw new DomainError(ErrorCode.NOT_FOUND, 'Объявление не найдено');
    }
    // Счётчик просмотров — подсказка автору, а не аналитика: кто смотрел,
    // мы не храним, иначе доска превращается в слежку.
    await this.prisma.listing.update({
      where: { id },
      data: { viewsCount: { increment: 1 } },
    });
    return this.toDto(row, viewerId);
  }

  async create(authorId: string, input: ListingInput): Promise<Listing> {
    const open = await this.prisma.listing.count({
      where: { authorId, status: ListingStatus.ACTIVE, expiresAt: { gt: new Date() } },
    });
    if (open >= MAX_OPEN_PER_AUTHOR) {
      throw new DomainError(
        ErrorCode.VALIDATION_FAILED,
        `Больше ${MAX_OPEN_PER_AUTHOR} открытых объявлений держать нельзя`,
      );
    }

    const author = await this.prisma.user.findUnique({
      where: { id: authorId },
      select: { telegramUsername: true },
    });
    // Telegram без имени пользователя не открыть: ссылку t.me/<username>
    // не из чего составить, и кнопка «Написать» вела бы в пустоту.
    const telegram = input.contactTelegram && Boolean(author?.telegramUsername);
    if (!telegram && !input.contactWhatsapp && !input.contactPhone) {
      throw new DomainError(
        ErrorCode.VALIDATION_FAILED,
        'Укажите способ связи. В вашем Telegram не задано имя пользователя, поэтому нужен номер телефона',
      );
    }

    const created = await this.prisma.listing.create({
      data: {
        kind: input.kind,
        authorId,
        brand: input.brand ?? null,
        model: input.model ?? null,
        year: input.year ?? null,
        price: input.price ?? null,
        pricePeriod: input.pricePeriod,
        terms: input.terms,
        city: input.city ?? null,
        contactTelegram: telegram,
        contactWhatsapp: input.contactWhatsapp ?? null,
        contactPhone: input.contactPhone ?? null,
        expiresAt: new Date(Date.now() + LIFETIME_DAYS * 24 * 60 * 60 * 1000),
      },
      include: withRelations,
    });
    return this.toDto(created, authorId);
  }

  async addPhoto(
    listingId: string,
    authorId: string,
    photo: { base64: string; contentType: string },
  ): Promise<Listing> {
    const listing = await this.requireOwn(listingId, authorId);
    const count = await this.prisma.listingPhoto.count({ where: { listingId } });
    if (count >= MAX_PHOTOS) {
      throw new DomainError(ErrorCode.VALIDATION_FAILED, `Не больше ${MAX_PHOTOS} фотографий`);
    }

    const path = await this.storage.uploadImage(
      photo.base64,
      photo.contentType,
      `listings/${listing.id}`,
    );
    await this.prisma.listingPhoto.create({ data: { listingId, path, sortOrder: count } });

    return this.toDto(await this.reload(listingId), authorId);
  }

  async removePhoto(listingId: string, photoId: string, authorId: string): Promise<Listing> {
    await this.requireOwn(listingId, authorId);
    const photo = await this.prisma.listingPhoto.findFirst({ where: { id: photoId, listingId } });
    if (!photo) throw new DomainError(ErrorCode.NOT_FOUND, 'Фотография не найдена');

    await this.prisma.listingPhoto.delete({ where: { id: photoId } });
    // Файл убираем после записи в базе: осиротевший файл безобиден,
    // а ссылка на исчезнувший файл — нет.
    await this.storage.remove(photo.path);
    return this.toDto(await this.reload(listingId), authorId);
  }

  /** Машина сдана: объявление уходит с доски, но остаётся у автора. */
  async close(listingId: string, authorId: string): Promise<Listing> {
    await this.requireOwn(listingId, authorId);
    await this.prisma.listing.update({
      where: { id: listingId },
      data: { status: ListingStatus.CLOSED, closedAt: new Date() },
    });
    return this.toDto(await this.reload(listingId), authorId);
  }

  async reopen(listingId: string, authorId: string): Promise<Listing> {
    await this.requireOwn(listingId, authorId, { allowClosed: true });
    await this.prisma.listing.update({
      where: { id: listingId },
      data: {
        status: ListingStatus.ACTIVE,
        closedAt: null,
        expiresAt: new Date(Date.now() + LIFETIME_DAYS * 24 * 60 * 60 * 1000),
      },
    });
    return this.toDto(await this.reload(listingId), authorId);
  }

  async remove(listingId: string, authorId: string): Promise<{ ok: true }> {
    const listing = await this.requireOwn(listingId, authorId, { allowClosed: true });
    const photos = await this.prisma.listingPhoto.findMany({ where: { listingId } });
    await this.prisma.listing.delete({ where: { id: listing.id } });
    for (const p of photos) await this.storage.remove(p.path);
    return { ok: true };
  }

  /** Жалоба: одна на человека, иначе счётчик легко накрутить. */
  async report(listingId: string, reporterId: string, reason: string): Promise<{ ok: true }> {
    const listing = await this.prisma.listing.findUnique({ where: { id: listingId } });
    if (!listing) throw new DomainError(ErrorCode.NOT_FOUND, 'Объявление не найдено');
    if (listing.authorId === reporterId) {
      throw new DomainError(ErrorCode.VALIDATION_FAILED, 'Это ваше объявление');
    }

    await this.prisma.listingReport.upsert({
      where: { listingId_reporterId: { listingId, reporterId } },
      create: { listingId, reporterId, reason },
      update: { reason, resolvedAt: null },
    });
    return { ok: true };
  }

  // ── Оператор ──────────────────────────────────────────────────────────────

  async listForAdmin(params: { onlyReported?: boolean } = {}) {
    const rows = await this.prisma.listing.findMany({
      where: params.onlyReported ? { reports: { some: { resolvedAt: null } } } : {},
      include: {
        ...withRelations,
        reports: { where: { resolvedAt: null }, select: { reason: true, createdAt: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });

    return rows.map((r) => ({
      ...this.toDto(r, ''),
      reports: r.reports.map((x) => ({ reason: x.reason, createdAt: x.createdAt.toISOString() })),
      hiddenReason: r.hiddenReason,
    }));
  }

  async hide(listingId: string, reason: string, actor: { id: string; name: string; ip?: string }) {
    const listing = await this.prisma.listing.findUnique({ where: { id: listingId } });
    if (!listing) throw new DomainError(ErrorCode.NOT_FOUND, 'Объявление не найдено');

    await this.prisma.$transaction(async (tx) => {
      await tx.listing.update({
        where: { id: listingId },
        data: { status: ListingStatus.HIDDEN, hiddenReason: reason },
      });
      await tx.listingReport.updateMany({
        where: { listingId, resolvedAt: null },
        data: { resolvedAt: new Date() },
      });
      await this.audit.record(tx, {
        actorType: AuditActorType.ADMIN,
        actorId: actor.id,
        actorName: actor.name,
        action: AuditAction.LISTING_HIDDEN,
        entityType: 'Listing',
        entityId: listingId,
        summary: `Объявление скрыто: ${reason}`,
        reason,
        ip: actor.ip ?? null,
      });
    });
    return { ok: true as const };
  }

  async restore(listingId: string, actor: { id: string; name: string; ip?: string }) {
    await this.prisma.$transaction(async (tx) => {
      await tx.listing.update({
        where: { id: listingId },
        data: { status: ListingStatus.ACTIVE, hiddenReason: null },
      });
      await this.audit.record(tx, {
        actorType: AuditActorType.ADMIN,
        actorId: actor.id,
        actorName: actor.name,
        action: AuditAction.LISTING_RESTORED,
        entityType: 'Listing',
        entityId: listingId,
        summary: 'Объявление возвращено на доску',
        ip: actor.ip ?? null,
      });
    });
    return { ok: true as const };
  }

  // ── Внутреннее ────────────────────────────────────────────────────────────

  private async reload(id: string): Promise<ListingRow> {
    const row = await this.prisma.listing.findUnique({ where: { id }, include: withRelations });
    if (!row) throw new DomainError(ErrorCode.NOT_FOUND, 'Объявление не найдено');
    return row;
  }

  private async requireOwn(
    id: string,
    authorId: string,
    opts: { allowClosed?: boolean } = {},
  ): Promise<ListingRow> {
    const row = await this.reload(id);
    // О чужом объявлении отвечаем «не найдено», а не «нельзя»: иначе перебором
    // можно выяснить, какие объявления вообще существуют.
    if (row.authorId !== authorId) {
      throw new DomainError(ErrorCode.NOT_FOUND, 'Объявление не найдено');
    }
    if (row.status === ListingStatus.HIDDEN) {
      throw new DomainError(ErrorCode.FORBIDDEN, 'Объявление скрыто оператором');
    }
    if (!opts.allowClosed && row.status === ListingStatus.CLOSED) {
      throw new DomainError(ErrorCode.VALIDATION_FAILED, 'Объявление закрыто');
    }
    return row;
  }

  private toDto(row: ListingRow, viewerId: string): Listing {
    return {
      id: row.id,
      kind: row.kind,
      status: row.status,
      brand: row.brand,
      model: row.model,
      year: row.year,
      price: row.price,
      pricePeriod: row.pricePeriod,
      terms: row.terms,
      city: row.city,
      photos: row.photos.map((p) => this.storage.publicUrl(p.path)),
      contact: {
        telegram: row.contactTelegram ? row.author.telegramUsername : null,
        whatsapp: row.contactWhatsapp,
        phone: row.contactPhone,
      },
      author: {
        firstName: row.author.firstName,
        isParkDriver: Boolean(row.author.driver),
      },
      createdAt: row.createdAt.toISOString(),
      isMine: row.authorId === viewerId,
    };
  }
}
