// src/users/public-users.controller.spec.ts
import { Test } from '@nestjs/testing';
import { PublicUsersController } from './public-users.controller';
import { UsersService } from './users.service';

describe('PublicUsersController', () => {
  let controller: PublicUsersController;
  const svc = {
    getPublicProfile: jest.fn().mockResolvedValue({ _id: 'u2' }),
    getSummary: jest.fn().mockResolvedValue({ userId: 'u2' }),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const m = await Test.createTestingModule({
      controllers: [PublicUsersController],
      providers: [{ provide: UsersService, useValue: svc }],
    }).compile();
    controller = m.get(PublicUsersController);
  });

  it('GET :id/profile passes the caller when signed in', async () => {
    await controller.getPublicProfile({ _id: 'u1' } as any, 'u2');
    expect(svc.getPublicProfile).toHaveBeenCalledWith('u2', 'u1');
  });

  it('GET :id/profile works anonymously', async () => {
    await controller.getPublicProfile(null, 'u2');
    expect(svc.getPublicProfile).toHaveBeenCalledWith('u2', undefined);
  });

  it('GET :id/summary passes the target id and the caller', async () => {
    await controller.getSummary({ _id: 'u1' } as any, 'u2');
    expect(svc.getSummary).toHaveBeenCalledWith('u2', 'u1');
  });

  it('GET :id/summary works anonymously', async () => {
    await controller.getSummary(null, 'u2');
    expect(svc.getSummary).toHaveBeenCalledWith('u2', undefined);
  });
});
