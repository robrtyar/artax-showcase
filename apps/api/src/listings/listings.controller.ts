import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import {
  listingInputSchema,
  listingPhotoUploadSchema,
  listingReportSchema,
  type Listing,
  type ListingInput,
  type ListingPhotoUpload,
  type ListingReportInput,
  type ListingsScreen,
} from '@artax/shared';

import { CurrentUser, type RequestUser } from '../auth/auth.types';
import { zodBody } from '../common/zod.pipe';
import { ListingsService } from './listings.service';

/**
 * Доска доступна любому, кто вошёл, — в том числе тем, кого нет в парке.
 * В этом и смысл: человек со стороны заходит посмотреть машины, а парк
 * получает его контакт. Поэтому здесь нет @Roles — только требование сессии.
 */
@Controller('listings')
export class ListingsController {
  constructor(private readonly listings: ListingsService) {}

  @Get()
  async list(
    @CurrentUser() user: RequestUser,
    @Query('kind') kind?: string,
    @Query('skip') skip?: string,
  ): Promise<ListingsScreen> {
    return this.listings.list({
      kind: kind === 'WANTED' ? 'WANTED' : 'OFFER',
      viewerId: user.sub,
      skip: Number(skip) || 0,
    });
  }

  @Get('mine')
  async mine(@CurrentUser() user: RequestUser): Promise<Listing[]> {
    return this.listings.listMine(user.sub);
  }

  @Get(':id')
  async one(@CurrentUser() user: RequestUser, @Param('id') id: string): Promise<Listing> {
    return this.listings.getById(id, user.sub);
  }

  @Post()
  async create(
    @CurrentUser() user: RequestUser,
    @Body(zodBody(listingInputSchema)) body: ListingInput,
  ): Promise<Listing> {
    return this.listings.create(user.sub, body);
  }

  /** Фотографии приходят по одной: так не упираемся в размер запроса. */
  @Post(':id/photos')
  async addPhoto(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body(zodBody(listingPhotoUploadSchema)) body: ListingPhotoUpload,
  ): Promise<Listing> {
    return this.listings.addPhoto(id, user.sub, body);
  }

  @Delete(':id/photos/:photoId')
  async removePhoto(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Param('photoId') photoId: string,
  ): Promise<Listing> {
    return this.listings.removePhoto(id, photoId, user.sub);
  }

  @Post(':id/close')
  async close(@CurrentUser() user: RequestUser, @Param('id') id: string): Promise<Listing> {
    return this.listings.close(id, user.sub);
  }

  @Post(':id/reopen')
  async reopen(@CurrentUser() user: RequestUser, @Param('id') id: string): Promise<Listing> {
    return this.listings.reopen(id, user.sub);
  }

  @Delete(':id')
  async remove(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.listings.remove(id, user.sub);
  }

  /** Жалоба оператору: объявление остаётся на доске, пока он не посмотрит. */
  @Post(':id/report')
  async report(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body(zodBody(listingReportSchema)) body: ListingReportInput,
  ) {
    return this.listings.report(id, user.sub, body.reason);
  }
}
