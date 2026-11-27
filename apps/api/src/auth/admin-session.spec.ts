import { AdminAuthService } from './admin-auth.service';
import { AuthGuard } from './auth.guard';

/**
 * Вход в админку живёт 30 дней и продлевается сам. Поэтому важно, чтобы
 * отключённый оператор терял доступ сразу, а не когда истечёт токен.
 */

function ctx(token = 'tok') {
  const req: Record<string, unknown> = { headers: { authorization: `Bearer ${token}` } };
  return {
    req,
    exec: { getHandler: () => null, getClass: () => null, switchToHttp: () => ({ getRequest: () => req }) } as never,
  };
}

describe('долгий вход в админку', () => {
  const payload = { sub: 'a1', kind: 'admin', roles: ['OPERATOR'] };
  const jwt = { verifyAsync: jest.fn().mockResolvedValue(payload) };
  const reflector = { getAllAndOverride: jest.fn().mockReturnValue(undefined) };

  it('активный оператор проходит', async () => {
    const prisma = { adminUser: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) } };
    const guard = new AuthGuard(jwt as never, reflector as never, prisma as never);
    await expect(guard.canActivate(ctx().exec)).resolves.toBe(true);
  });

  it('отключённый оператор — отказ, даже с живым токеном', async () => {
    const prisma = { adminUser: { findUnique: jest.fn().mockResolvedValue({ isActive: false }) } };
    const guard = new AuthGuard(jwt as never, reflector as never, prisma as never);
    await expect(guard.canActivate(ctx().exec)).rejects.toThrow('Доступ отключён');
  });

  it('база не дёргается на каждый запрос — раз в минуту на оператора', async () => {
    const findUnique = jest.fn().mockResolvedValue({ isActive: true });
    const guard = new AuthGuard(jwt as never, reflector as never, { adminUser: { findUnique } } as never);
    await guard.canActivate(ctx().exec);
    await guard.canActivate(ctx().exec);
    expect(findUnique).toHaveBeenCalledTimes(1);
  });

  it('водителя проверка оператора не касается', async () => {
    const findUnique = jest.fn();
    const driverJwt = { verifyAsync: jest.fn().mockResolvedValue({ sub: 'u1', kind: 'telegram', roles: ['DRIVER'] }) };
    const guard = new AuthGuard(driverJwt as never, reflector as never, { adminUser: { findUnique } } as never);
    await expect(guard.canActivate(ctx().exec)).resolves.toBe(true);
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('продление выдаёт новый токен на 30 дней; отключённому — нет', async () => {
    const signAsync = jest.fn().mockResolvedValue('new-token');
    const active = { id: 'a1', role: 'OPERATOR', fullName: 'Оператор', isActive: true };
    const make = (admin: unknown) =>
      new AdminAuthService(
        { adminUser: { findUnique: jest.fn().mockResolvedValue(admin) } } as never,
        { signAsync } as never,
        {} as never,
        {} as never,
        {} as never,
      );
    await expect(make(active).refresh('a1')).resolves.toEqual(expect.objectContaining({ token: 'new-token' }));
    expect(signAsync).toHaveBeenCalledWith(expect.anything(), { expiresIn: '30d' });
    await expect(make({ ...active, isActive: false }).refresh('a1')).rejects.toThrow('Нужен вход');
  });
});
