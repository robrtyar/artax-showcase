import { createHash } from 'node:crypto';

import { WebLoginService } from './web-login.service';
import { normalizePhone } from '../common/crypto.service';

/**
 * Вход на сайт по коду от бота. Код открывает доступ к деньгам водителя,
 * поэтому проверяем каждую защиту: перебор, повтор, просрочку, частоту
 * и то, что форма не выдаёт, есть ли номер в парке.
 */

type Code = { id: string; codeHash: string; expiresAt: Date; attempts: number; usedAt: Date | null; createdAt: Date };

function setup(opts: { user?: boolean; codes?: Code[]; ipCount?: number; driverUser?: boolean } = {}) {
  const codes: Code[] = opts.codes ?? [];
  const user = { id: 'u1', telegramId: 42n, locale: 'ru', isBlocked: false, driver: { id: 'd1' } };
  const sent: string[] = [];

  const prisma = {
    user: {
      findMany: jest.fn().mockResolvedValue(opts.user === false ? [] : [user]),
      findUnique: jest.fn().mockResolvedValue({ isBlocked: false }),
    },
    driver: {
      // Водитель, у которого этот номер — во Fleet или «для входа», а Telegram на другом номере.
      findFirst: jest.fn().mockResolvedValue(opts.driverUser ? { user } : null),
    },
    webLoginCode: {
      count: jest.fn().mockResolvedValue(opts.ipCount ?? 0),
      findMany: jest.fn().mockImplementation(async () => [...codes].reverse()),
      findFirst: jest.fn().mockImplementation(async () => codes[codes.length - 1] ?? null),
      create: jest.fn().mockImplementation(async ({ data }) => {
        const row = { id: `c${codes.length + 1}`, attempts: 0, usedAt: null, createdAt: new Date(), ...data };
        codes.push(row);
        return row;
      }),
      update: jest.fn().mockImplementation(async ({ where, data }) => {
        const row = codes.find((c) => c.id === where.id)!;
        if (data.codeHash) row.codeHash = data.codeHash;
        if (data.attempts?.increment) row.attempts += data.attempts.increment;
        return row;
      }),
      updateMany: jest.fn().mockImplementation(async ({ where }) => {
        const row = codes.find((c) => c.id === where.id && c.usedAt === null);
        if (!row) return { count: 0 };
        row.usedAt = new Date();
        return { count: 1 };
      }),
    },
  };
  const crypto = { blindIndex: (v: string) => createHash('sha256').update(v).digest('hex') };
  const bot = {
    send: jest.fn().mockImplementation(async (_id: bigint, text: string) => {
      sent.push(text);
      return { messageId: 1n, error: null };
    }),
  };
  const i18n = { t: (_k: string, _l: string, p: { code: string }) => `code ${p.code}` };
  const auth = {
    attachByPhoneIfPossible: jest.fn(),
    buildSessionUser: jest.fn().mockResolvedValue({ id: 'u1', roles: ['DRIVER'], entry: 'DRIVER_HOME' }),
  };
  const jwt = { signAsync: jest.fn().mockResolvedValue('token') };
  const audit = { recordStandalone: jest.fn() };

  const service = new WebLoginService(
    prisma as never,
    jwt as never,
    crypto as never,
    audit as never,
    bot as never,
    i18n as never,
    auth as never,
  );
  const lastCode = () => /code (\d{6})/.exec(sent[sent.length - 1] ?? '')?.[1] ?? '';
  return { service, prisma, bot, jwt, audit, codes, lastCode };
}

describe('вход на сайт по коду из Telegram', () => {
  it('код приходит в Telegram, верный код впускает и выдаёт токен сайта', async () => {
    const s = setup();
    await s.service.requestCode('+374 77 000001');
    expect(s.bot.send).toHaveBeenCalledWith(42n, expect.stringMatching(/code \d{6}/));
    // В базе только хэш, самого кода нет.
    expect(s.codes[0]!.codeHash).not.toContain(s.lastCode());

    const result = await s.service.verify('+374 77 000001', s.lastCode());
    expect(result.token).toBe('token');
    expect(s.jwt.signAsync).toHaveBeenCalledWith(expect.objectContaining({ sub: 'u1', kind: 'web' }));
    expect(s.audit.recordStandalone).toHaveBeenCalledWith(expect.objectContaining({ action: 'WEB_LOGIN' }));
  });

  it('номера нет у нас — ответ тот же, но в Telegram ничего не уходит', async () => {
    const s = setup({ user: false });
    await expect(s.service.requestCode('+374 77 999999')).resolves.toEqual({ sent: true });
    expect(s.bot.send).not.toHaveBeenCalled();
  });

  it('ввёл номер из Fleet, а Telegram у него на другом номере — код уходит в его Telegram', async () => {
    const s = setup({ user: false, driverUser: true });
    await s.service.requestCode('+374 77 100011');
    expect(s.bot.send).toHaveBeenCalledWith(42n, expect.stringMatching(/code \d{6}/));
  });

  it('неверный код — отказ и счётчик попыток', async () => {
    const s = setup();
    await s.service.requestCode('+37477000001');
    const wrong = s.lastCode() === '000000' ? '111111' : '000000';
    await expect(s.service.verify('+37477000001', wrong)).rejects.toThrow('Код неверный');
    expect(s.codes[0]!.attempts).toBe(1);
  });

  it('после пяти ошибок код сгорает, даже верный', async () => {
    const s = setup();
    await s.service.requestCode('+37477000001');
    const right = s.lastCode();
    s.codes[0]!.attempts = 5;
    await expect(s.service.verify('+37477000001', right)).rejects.toThrow('Код неверный');
  });

  it('код одноразовый', async () => {
    const s = setup();
    await s.service.requestCode('+37477000001');
    const code = s.lastCode();
    await s.service.verify('+37477000001', code);
    await expect(s.service.verify('+37477000001', code)).rejects.toThrow('Код неверный');
  });

  it('просроченный код не принимается', async () => {
    const s = setup();
    await s.service.requestCode('+37477000001');
    s.codes[0]!.expiresAt = new Date(Date.now() - 1000);
    await expect(s.service.verify('+37477000001', s.lastCode())).rejects.toThrow('Код неверный');
  });

  it('второй код раньше чем через минуту не отправляется', async () => {
    const s = setup();
    await s.service.requestCode('+37477000001');
    await expect(s.service.requestCode('+37477000001')).rejects.toThrow('подождите');
    expect(s.bot.send).toHaveBeenCalledTimes(1);
  });

  it('с одного адреса — не больше двадцати кодов в час', async () => {
    const s = setup({ ipCount: 20 });
    await expect(s.service.requestCode('+37477000001', '1.2.3.4')).rejects.toThrow('Слишком много');
    expect(s.bot.send).not.toHaveBeenCalled();
  });
});

describe('номер в местном формате', () => {
  it('041 123 456 и +374 41 123456 — один и тот же номер', () => {
    expect(normalizePhone('041 123 456')).toBe('37441123456');
    expect(normalizePhone('+374 41 123456')).toBe('37441123456');
    expect(normalizePhone('41123456')).toBe('37441123456');
  });
});
