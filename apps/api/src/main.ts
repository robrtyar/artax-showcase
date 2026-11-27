import 'reflect-metadata';

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';

import { AppModule } from './app.module';
import { DomainExceptionFilter } from './common/domain-exception.filter';
import { ENV, type AppEnv } from './common/env';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: false });
  const env = app.get<AppEnv>(ENV);
  const logger = new Logger('Bootstrap');

  // Фотографии объявлений приходят в теле запроса, а не отдельным файлом:
  // так не нужен разбор multipart. Стандартный предел в 100 КБ для них мал,
  // поэтому поднимаем — но не до бесконечности, иначе это способ забить
  // память сервера одним запросом.
  app.useBodyParser('json', { limit: '8mb' });

  app.setGlobalPrefix('api');
  app.useGlobalFilters(new DomainExceptionFilter());
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));

  // Адреса фронтов всегда в списке: их подставляет сам хостинг, а забыть
  // продублировать их в CORS_ORIGINS — самый обычный способ получить
  // «приложение не открывается» сразу после переезда на новый адрес.
  // В разработке не ограничиваем: фронты ходят через прокси Vite, а лишняя
  // строгость тут только мешает отлаживать с телефона через туннель.
  const origins = [...new Set([...env.CORS_ORIGINS, env.MINIAPP_URL, env.ADMIN_URL])];

  app.enableCors({
    origin: env.NODE_ENV === 'production' ? origins : true,
    credentials: false,
    allowedHeaders: ['Content-Type', 'Authorization'],
  });

  app.enableShutdownHooks();

  await app.listen(env.API_PORT, '0.0.0.0');
  logger.log(`API слушает порт ${env.API_PORT}, Fleet: ${env.FLEET_PROVIDER}, выплаты: ${env.PAYOUT_PROVIDER}`);
}

void bootstrap();
