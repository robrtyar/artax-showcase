import { z } from 'zod';

/**
 * Конфигурация читается один раз при старте и проверяется схемой:
 * сервер не поднимется с кривым или пустым секретом, а не упадёт потом в бою.
 * Секреты берутся только отсюда — ни в коде, ни в репозитории, ни в логах их нет.
 */
/**
 * Хостинг отдаёт адрес сервиса без схемы — «your-api.onrender.com». Нам же
 * нужен полный: по нему бот открывает mini app и по нему же сверяется CORS.
 * Дописываем https сами, чтобы адреса не приходилось переносить руками:
 * именно на ручном переносе адрес и протухал, а вход ломался молча.
 */
const withScheme = (v: string): string =>
  v === '' || /^https?:\/\//.test(v) ? v : `https://${v}`;

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    TZ: z.string().default('Asia/Yerevan'),

    DATABASE_URL: z.string().min(1),
    REDIS_URL: z.string().default('redis://localhost:6379'),

    API_PORT: z.coerce.number().int().default(3000),
    API_PUBLIC_URL: z.string().default('http://localhost:3000').transform(withScheme),
    CORS_ORIGINS: z
      .string()
      .default('')
      .transform((v) => v.split(',').map((s) => withScheme(s.trim())).filter(Boolean)),

    JWT_SECRET: z.string().min(32, 'JWT_SECRET: минимум 32 символа'),
    JWT_DRIVER_TTL: z.string().default('30d'),

    DATA_ENCRYPTION_KEY: z
      .string()
      .regex(/^[0-9a-fA-F]{64}$/, 'DATA_ENCRYPTION_KEY: 32 байта в hex (64 символа)'),

    // В разработке можно подняться без бота: уведомления просто не уходят,
    // а вход через Telegram всё равно не пройдёт — подпись не сойдётся.
    TELEGRAM_BOT_TOKEN: z.string().default(''),
    TELEGRAM_BOT_USERNAME: z.string().default(''),
    TELEGRAM_WEBHOOK_SECRET: z.string().default(''),
    MINIAPP_URL: z.string().default('http://localhost:5173').transform(withScheme),
    /** Адрес админки. Нужен, чтобы CORS собирался сам, без ручного списка. */
    ADMIN_URL: z.string().default('http://localhost:5174').transform(withScheme),

    FLEET_PROVIDER: z.enum(['mock', 'yandex']).default('mock'),
    FLEET_API_BASE_URL: z.string().default('https://fleet-api.taxi.yandex.net'),
    FLEET_PARK_ID: z.string().default(''),
    /** Если парку выдали отдельный X-Client-ID — он сюда; иначе подбирается. */
    FLEET_CLIENT_ID: z.string().default(''),
    /** Старый идентификатор парка из Диспетчерской. Используется в подборе. */
    FLEET_CLID: z.string().default(''),
    FLEET_API_KEY: z.string().default(''),
    FLEET_SYNC_INTERVAL_SEC: z.coerce.number().int().min(30).default(120),

    PAYOUT_PROVIDER: z.enum(['manual', 'idram']).default('manual'),
    /** Адрес Idram Direct Transfer Interface. */
    IDRAM_API_BASE_URL: z.string().default('https://money.idram.am/transinternal.aspx'),
    /** IdramID кошелька парка — он же EDP_SOURCE_ACCOUNT. */
    IDRAM_SOURCE_ACCOUNT: z.string().default(''),
    /** SECRET_KEY: им подписывается запрос, в запрос не передаётся. */
    IDRAM_SECRET_KEY: z.string().default(''),

    STORAGE_DRIVER: z.enum(['local', 's3', 'supabase']).default('local'),
    STORAGE_LOCAL_PATH: z.string().default('./storage'),
    /// Хранилище Supabase: фотографии объявлений. Диск у бесплатного
    /// хостинга временный — всё, что лежит рядом с приложением, исчезает
    /// при каждом обновлении, поэтому картинки живут отдельно.
    SUPABASE_URL: z.string().default(''),
    SUPABASE_SERVICE_KEY: z.string().default(''),
    SUPABASE_BUCKET: z.string().default('listings'),
    S3_ENDPOINT: z.string().default(''),
    S3_REGION: z.string().default(''),
    S3_BUCKET: z.string().default(''),
    S3_ACCESS_KEY: z.string().default(''),
    S3_SECRET_KEY: z.string().default(''),

    BOOTSTRAP_OWNER_EMAIL: z.string().email().default('owner@example.com'),
    BOOTSTRAP_OWNER_PASSWORD: z.string().default(''),
    TOTP_ISSUER: z.string().default('ARTAX Admin'),
  })
  .superRefine((env, ctx) => {
    if (env.FLEET_PROVIDER === 'yandex') {
      // FLEET_CLIENT_ID не требуем: формат X-Client-ID подбирается сам.
      for (const key of ['FLEET_PARK_ID', 'FLEET_API_KEY'] as const) {
        if (!env[key]) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [key],
            message: `${key} обязателен при FLEET_PROVIDER=yandex`,
          });
        }
      }
    }
    if (env.PAYOUT_PROVIDER === 'idram') {
      for (const key of ['IDRAM_SOURCE_ACCOUNT', 'IDRAM_SECRET_KEY'] as const) {
        if (!env[key]) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [key],
            message: `${key} обязателен при PAYOUT_PROVIDER=idram`,
          });
        }
      }
    }
    if (env.NODE_ENV === 'production' && env.FLEET_PROVIDER === 'mock') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['FLEET_PROVIDER'],
        message: 'В production нельзя работать на моках Fleet',
      });
    }
    if (env.NODE_ENV === 'production' && !env.TELEGRAM_BOT_TOKEN) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['TELEGRAM_BOT_TOKEN'],
        message: 'Без токена бота в production не работают ни вход, ни уведомления',
      });
    }
    if (env.NODE_ENV === 'production') {
      // Вебхук без секрета принимал бы апдейты от кого угодно: подделать
      // «водитель поделился номером» можно было бы с чужого компьютера.
      if (env.TELEGRAM_WEBHOOK_SECRET.length < 16) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['TELEGRAM_WEBHOOK_SECRET'],
          message: 'В production нужен секрет вебхука, минимум 16 символов',
        });
      }
      // На этот адрес бот сам ставит вебхук. Если он локальный, Telegram
      // просто не дойдёт, и вход молча перестанет работать.
      if (!/^https:\/\//.test(env.API_PUBLIC_URL) || /localhost|127\.0\.0\.1/.test(env.API_PUBLIC_URL)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['API_PUBLIC_URL'],
          message: 'API_PUBLIC_URL в production — публичный https-адрес сервиса',
        });
      }
    }
  });

export type AppEnv = z.infer<typeof envSchema>;

let cached: AppEnv | null = null;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  if (cached) return cached;
  // Хостинги (Render, Fly, Railway) сами выдают порт в PORT и ждут, что
  // сервис послушает именно его. Свой API_PORT при этом главнее.
  const parsed = envSchema.safeParse({ API_PORT: source.PORT, ...source });
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  • ${i.path.join('.')}: ${i.message}`);
    // Печатаем только названия переменных и причины — значения секретов не логируем.
    throw new Error(`Конфигурация не прошла проверку:\n${lines.join('\n')}`);
  }
  cached = parsed.data;
  return cached;
}

export const ENV = 'ENV';
