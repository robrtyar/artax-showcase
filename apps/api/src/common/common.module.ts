import { Global, Module } from '@nestjs/common';

import { AuditService } from './audit.service';
import { CryptoService } from './crypto.service';
import { ENV, loadEnv } from './env';
import { IdempotencyService } from './idempotency.service';
import { PrismaService } from './prisma.service';
import { StorageService } from './storage.service';

/** Базовый слой: конфиг, база, шифрование, журнал, идемпотентность. */
@Global()
@Module({
  providers: [
    { provide: ENV, useFactory: () => loadEnv() },
    PrismaService,
    CryptoService,
    AuditService,
    IdempotencyService,
    StorageService,
  ],
  exports: [ENV, PrismaService, CryptoService, AuditService, IdempotencyService, StorageService],
})
export class CommonModule {}
