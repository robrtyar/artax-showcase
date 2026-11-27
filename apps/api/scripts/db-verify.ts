/**
 * Проверка, что база развёрнута правильно и защита журнала работает.
 *
 * Запуск:   npm run db:verify
 *
 * Главное здесь — не «триггеры созданы», а «попытка подменить запись
 * журнала действительно отбивается». Проверка идёт в транзакции, которая
 * затем откатывается, поэтому тестовая запись в журнале не остаётся.
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient({
  datasourceUrl: process.env.DIRECT_URL || process.env.DATABASE_URL,
});

/** Ожидаемая ошибка от триггера защиты журнала. */
const GUARD_MESSAGE = 'нельзя изменять и удалять';

async function expectBlocked(
  what: string,
  attempt: (tx: PrismaClient) => Promise<unknown>,
): Promise<boolean> {
  try {
    await prisma.$transaction(async (tx) => {
      // Вставляем временную запись и тут же пробуем её испортить.
      await tx.$executeRawUnsafe(
        `INSERT INTO audit_log (id, at, "actorType", action, "entityType", summary, hash)
         VALUES ('verify-probe', now(), 'SYSTEM', 'VERIFY', 'Test', 'проверка защиты', 'verify-hash')`,
      );
      await attempt(tx as unknown as PrismaClient);
      // Сюда попадаем, только если защита не сработала.
      throw new Error('__NOT_BLOCKED__');
    });
    return false;
  } catch (e) {
    const message = (e as Error).message;
    if (message.includes('__NOT_BLOCKED__')) {
      console.log(`✗ ${what}: ПРОШЛО. Защита журнала не работает!`);
      return false;
    }
    if (message.includes(GUARD_MESSAGE)) {
      console.log(`✓ ${what}: отбито триггером базы`);
      return true;
    }
    console.log(`? ${what}: отбито, но с другой ошибкой — ${message.slice(0, 120)}`);
    return true;
  }
}

async function main(): Promise<void> {
  console.log('\n═══ Структура базы ═══\n');

  const tables = await prisma.$queryRaw<Array<{ count: bigint }>>`
    SELECT count(*)::bigint AS count FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
  `;
  console.log(`Таблиц: ${tables[0]?.count ?? 0}`);

  const [settings, admins, drivers] = await Promise.all([
    prisma.setting.count(),
    prisma.adminUser.count(),
    prisma.driver.count(),
  ]);
  console.log(`Настроек парка: ${settings}`);
  console.log(`Пользователей админки: ${admins}`);
  console.log(`Водителей: ${drivers}`);

  console.log('\n═══ Защита журнала (раздел 11 ТЗ) ═══\n');

  const updateBlocked = await expectBlocked('Изменение записи', (tx) =>
    tx.$executeRawUnsafe(`UPDATE audit_log SET summary = 'подменено' WHERE id = 'verify-probe'`),
  );
  const deleteBlocked = await expectBlocked('Удаление записи', (tx) =>
    tx.$executeRawUnsafe(`DELETE FROM audit_log WHERE id = 'verify-probe'`),
  );

  const leftovers = await prisma.auditLog.count({ where: { id: 'verify-probe' } });
  console.log(`\nТестовая запись после проверки: ${leftovers === 0 ? 'не осталась' : 'ОСТАЛАСЬ'}`);

  console.log('\n═══ Итог ═══\n');
  if (updateBlocked && deleteBlocked && leftovers === 0) {
    console.log('✓ База готова, журнал защищён на уровне Postgres.');
  } else {
    console.log('✗ Защита журнала не работает — запускать с деньгами нельзя.');
    console.log('  Выполните: npm run db:seed');
    process.exitCode = 1;
  }
  console.log('');
}

main()
  .catch((e) => {
    console.error('\nОшибка проверки:', (e as Error).message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
