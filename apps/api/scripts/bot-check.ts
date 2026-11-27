/**
 * Проверка бота парка: тот ли токен, как зовут бота, готов ли mini app.
 *
 * Запуск:   npm run bot:check
 *
 * Скрипт только читает (getMe, getWebhookInfo) и ничего не меняет у бота:
 * ни вебхук, ни кнопку меню он не трогает. Базу данных тоже не требует.
 * Токен в выводе не печатается.
 */

interface BotInfo {
  id: number;
  username?: string;
  first_name?: string;
  can_join_groups?: boolean;
  can_read_all_group_messages?: boolean;
}

interface WebhookInfo {
  url?: string;
  pending_update_count?: number;
  last_error_date?: number;
  last_error_message?: string;
}

const TUNNEL_HINT = [
  '  Для проверки с телефона поднимите туннель до локального приложения:',
  '    cloudflared tunnel --url http://localhost:5173',
  '  и впишите выданный https-адрес в MINIAPP_URL и в кнопку меню у @BotFather.',
].join('\n');

async function callBot<T>(token: string, method: string): Promise<T> {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`);
  const json = (await res.json()) as { ok: boolean; result?: T; description?: string };
  if (!json.ok) throw new Error(json.description ?? `Telegram ответил ошибкой на ${method}`);
  return json.result as T;
}

async function main(): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    console.error('Не задан TELEGRAM_BOT_TOKEN.');
    console.error('Создайте бота у @BotFather, вставьте токен в .env и запустите снова.');
    process.exit(1);
  }

  console.log('\n═══ Бот ═══\n');

  let me: BotInfo;
  try {
    me = await callBot<BotInfo>(token, 'getMe');
  } catch (e) {
    console.error(`✗ Токен не принят: ${(e as Error).message}`);
    console.error('  Проверьте, что скопировали его целиком, вместе с цифрами до двоеточия.');
    process.exit(1);
  }

  console.log(`✓ Токен рабочий`);
  console.log(`  Имя:     ${me.first_name ?? '—'}`);
  console.log(`  Адрес:   @${me.username ?? '—'}`);
  console.log(`  ID:      ${me.id}`);

  // Имя бота нужно для реферальных ссылок вида t.me/<bot>?start=КОД.
  const configured = process.env.TELEGRAM_BOT_USERNAME;
  if (!configured) {
    console.log(`\n⚠ TELEGRAM_BOT_USERNAME не задан. Впишите в .env: ${me.username ?? ''}`);
  } else if (me.username && configured.replace('@', '') !== me.username) {
    console.log(`\n⚠ В .env указан @${configured}, а токен принадлежит @${me.username}.`);
  } else {
    console.log(`  В .env имя совпадает с токеном`);
  }

  console.log('\n═══ Доставка сообщений ═══\n');
  const hook = await callBot<WebhookInfo>(token, 'getWebhookInfo');
  if (hook.url) {
    console.log(`Вебхук: ${hook.url}`);
    console.log(`Необработанных обновлений: ${hook.pending_update_count ?? 0}`);
    if (hook.last_error_message) {
      console.log(`⚠ Последняя ошибка доставки: ${hook.last_error_message}`);
    }
  } else {
    console.log('Вебхук не настроен — в разработке это нормально:');
    console.log('сервер сам читает сообщения (long polling) при NODE_ENV=development.');
    console.log('На боевом сервере вебхук ставится отдельно.');
  }

  console.log('\n═══ Mini app ═══\n');
  const url = process.env.MINIAPP_URL ?? '';
  if (!url) {
    console.log('⚠ MINIAPP_URL не задан.');
  } else if (!url.startsWith('https://')) {
    console.log(`⚠ MINIAPP_URL = ${url}`);
    console.log('  Telegram открывает mini app только по HTTPS.');
    console.log(TUNNEL_HINT);
  } else {
    // Одного «https» мало: адрес из шаблона выглядит правильно, но может
    // никуда не вести. Проверяем, что по нему кто-то отвечает.
    console.log(`MINIAPP_URL = ${url}`);
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10_000);
      const res = await fetch(url, { signal: controller.signal, redirect: 'follow' });
      clearTimeout(timer);

      if (res.ok) {
        console.log(`✓ Адрес отвечает (HTTP ${res.status}) — Telegram сможет открыть mini app`);
      } else {
        console.log(`⚠ Адрес отвечает ошибкой HTTP ${res.status}`);
        console.log('  Mini app не откроется, пока там не появится приложение.');
      }
    } catch {
      console.log('✗ Адрес не отвечает: домена нет или он не поднят.');
      console.log('  Mini app по нему не откроется.');
      console.log(TUNNEL_HINT);
    }
  }

  console.log('\n═══ Что осталось сделать у @BotFather ═══\n');
  console.log('1. /setmenubutton — кнопка, открывающая mini app по адресу выше.');
  console.log('2. /setdescription и /setabouttext — что это за бот (видят водители).');
  console.log('3. /setuserpic — логотип ARTAX из assets/artax-logo.jpg.');
  console.log('');
  console.log('Кнопку можно поставить и программно, но это изменение самого бота,');
  console.log('поэтому скрипт этого не делает.\n');
}

main().catch((e) => {
  console.error('\nОшибка проверки:', (e as Error).message);
  process.exit(1);
});
