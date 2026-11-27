import { AdminService } from './admin.service';

/**
 * «Номер для входа»: Telegram водителя на другом номере, чем профиль во Fleet.
 * Оператор задаёт его после звонка. Проверяем, что чужой номер не задать,
 * прежний Telegram отвязывается, а уже знакомый боту — привязывается сразу.
 */

function setup(opts: {
  driverUserId?: string | null;
  takenBy?: { firstName: string; lastName: string } | null;
  user?: { id: string; driver: { id: string; firstName: string; lastName: string } | null } | null;
} = {}) {
  const driver = { id: 'd1', phoneHash: 'h:37477100011', userId: opts.driverUserId ?? null };
  const tx = {
    driver: { update: jest.fn() },
    userRole: { upsert: jest.fn(), deleteMany: jest.fn() },
  };
  const prisma = {
    driver: {
      findUniqueOrThrow: jest.fn().mockResolvedValue(driver),
      findFirst: jest.fn().mockResolvedValue(opts.takenBy ?? null),
    },
    user: { findFirst: jest.fn().mockResolvedValue(opts.user ?? null) },
    $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const crypto = { blindIndex: (v: string) => `h:${v}` };
  const notifications = { notifyDriver: jest.fn() };
  const service = new AdminService(
    prisma as never,
    crypto as never,
    { record: jest.fn() } as never,
    {} as never,
    notifications as never,
    {} as never,
    {} as never,
  );
  return { service, tx, notifications, actor: { id: 'admin', name: 'Оператор' } };
}

describe('номер для входа', () => {
  it('задаём номер — сохраняется, вход будет с него', async () => {
    const s = setup();
    await expect(s.service.setLoginPhone('d1', '+374 55 100011', 'звонил, подтвердил', s.actor)).resolves.toEqual({
      attachedNow: false,
    });
    expect(s.tx.driver.update).toHaveBeenCalledWith({
      where: { id: 'd1' },
      data: { loginPhone: '37455100011', loginPhoneHash: 'h:37455100011', userId: null },
    });
  });

  it('Telegram с этим номером уже открывал бота — привязываем сразу и пишем водителю', async () => {
    const s = setup({ user: { id: 'u-new', driver: null } });
    await expect(s.service.setLoginPhone('d1', '+37455100011', 'звонил', s.actor)).resolves.toEqual({ attachedNow: true });
    expect(s.tx.driver.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ userId: 'u-new' }) }));
    expect(s.tx.userRole.upsert).toHaveBeenCalled();
    expect(s.notifications.notifyDriver).toHaveBeenCalled();
  });

  it('прежний Telegram с другим номером отвязывается — у водителя он один', async () => {
    const s = setup({ driverUserId: 'u-old' });
    await s.service.setLoginPhone('d1', '+37455100011', 'звонил', s.actor);
    expect(s.tx.userRole.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u-old', role: 'DRIVER' } });
    expect(s.tx.driver.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ userId: null }) }));
  });

  it('номер принадлежит другому водителю — отказ', async () => {
    const s = setup({ takenBy: { firstName: 'Гор', lastName: 'Петросян' } });
    await expect(s.service.setLoginPhone('d1', '+37455100011', 'звонил', s.actor)).rejects.toThrow('Петросян');
    expect(s.tx.driver.update).not.toHaveBeenCalled();
  });

  it('Telegram с этим номером уже у другого водителя — отказ', async () => {
    const s = setup({ user: { id: 'u2', driver: { id: 'd2', firstName: 'Гор', lastName: 'Петросян' } } });
    await expect(s.service.setLoginPhone('d1', '+37455100011', 'звонил', s.actor)).rejects.toThrow('уже привязан');
  });

  it('номер из Fleet задавать незачем — по нему и так входит', async () => {
    const s = setup();
    await expect(s.service.setLoginPhone('d1', '+37477100011', 'звонил', s.actor)).rejects.toThrow('и так');
  });

  it('убрать номер для входа — вход снова по номеру из Fleet', async () => {
    const s = setup();
    await s.service.setLoginPhone('d1', null, 'вернул Telegram на рабочий номер', s.actor);
    expect(s.tx.driver.update).toHaveBeenCalledWith({ where: { id: 'd1' }, data: { loginPhone: null, loginPhoneHash: null } });
  });
});

describe('поиск водителей в админке', () => {
  function search(q: string) {
    const findMany = jest.fn().mockResolvedValue([]);
    const service = new AdminService({ driver: { findMany } } as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never);
    return service.searchDrivers(q).then(() => JSON.stringify(findMany.mock.calls[0][0].where));
  }

  it('запрос по имени не сравнивает телефон — водители без телефона не лезут в каждый результат', async () => {
    const where = await search('Артур');
    expect(where).not.toContain('phone');
    expect(where).toContain('artur');
  });

  it('кириллица ищется и в латинском написании', async () => {
    expect(await search('Хачатрян')).toContain('khachatryan');
  });

  it('цифры — ищем по хвосту телефона и по госномеру', async () => {
    const where = await search('077 123456');
    expect(where).toContain('"phone":{"contains":"77123456"}');
  });
});
