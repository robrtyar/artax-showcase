/**
 * Начальное наполнение базы:
 *  1. защита журнала от изменения и удаления (триггеры в Postgres);
 *  2. настройки парка со значениями по умолчанию из ТЗ;
 *  3. первый владелец парка для входа в админку.
 *
 * Сид идемпотентен: его можно запускать повторно, ничего не задвоится.
 * Запуск: npm run db:seed
 */
import { PrismaClient } from '@prisma/client';
import { SETTINGS } from '@artax/shared';
import * as bcrypt from 'bcryptjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Сид создаёт триггеры, то есть меняет структуру базы. Такие команды идут
// мимо пулера — через него они либо не проходят, либо ведут себя непредсказуемо.
const prisma = new PrismaClient({
  datasourceUrl: process.env.DIRECT_URL || process.env.DATABASE_URL,
});

async function applyAuditProtection(): Promise<void> {
  const sql = readFileSync(join(__dirname, 'sql', 'audit-append-only.sql'), 'utf8');

  // Postgres не принимает несколько команд в одном подготовленном запросе,
  // поэтому выполняем их по очереди. Разделитель — строка --@@ .
  const statements = sql
    .split(/^--@@\s*$/m)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !/^(--[^\n]*\n?)+$/.test(s));

  for (const statement of statements) {
    await prisma.$executeRawUnsafe(statement);
  }

  console.log(`✓ Журнал защищён от изменения и удаления (команд: ${statements.length})`);
}

async function seedSettings(): Promise<void> {
  const existing = new Set(
    (await prisma.setting.findMany({ select: { key: true } })).map((s) => s.key),
  );
  const missing = SETTINGS.filter((s) => !existing.has(s.key));
  if (missing.length > 0) {
    await prisma.setting.createMany({
      data: missing.map((s) => ({ key: s.key, value: s.default as never })),
      skipDuplicates: true,
    });
  }
  console.log(`✓ Настройки: ${existing.size} уже были, добавлено ${missing.length}`);
}

async function seedOwner(): Promise<void> {
  const email = (process.env.BOOTSTRAP_OWNER_EMAIL ?? 'owner@example.com').toLowerCase();
  const password = process.env.BOOTSTRAP_OWNER_PASSWORD;

  const already = await prisma.adminUser.findUnique({ where: { email } });
  if (already) {
    console.log(`✓ Владелец парка уже заведён: ${email}`);
    return;
  }
  if (!password) {
    console.log('⚠ BOOTSTRAP_OWNER_PASSWORD не задан — владелец парка не создан.');
    console.log('  Задайте пароль в .env и запустите сид ещё раз.');
    return;
  }
  if (password.length < 12) {
    throw new Error('BOOTSTRAP_OWNER_PASSWORD: минимум 12 символов');
  }

  await prisma.adminUser.create({
    data: {
      email,
      passwordHash: bcrypt.hashSync(password, 12),
      fullName: 'Владелец парка',
      role: 'PARK_OWNER',
    },
  });
  console.log(`✓ Владелец парка создан: ${email}`);
  console.log('  Сразу после первого входа включите двухфакторную проверку.');
}

async function main(): Promise<void> {
  await applyAuditProtection();
  await seedSettings();
  await seedOwner();
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
