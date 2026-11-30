import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Repository } from 'typeorm';
import { User } from '../../users/entities/user.entity';
import { Company } from '../../companies/entities/company.entity';
import { JwtStrategy } from './jwt.strategy';

describe('JwtStrategy', () => {
  let usersRepository: { findOne: jest.Mock };
  let companiesRepository: { findOne: jest.Mock };
  let strategy: JwtStrategy;

  const claims = {
    sub: 'user-1',
    email: 'user@example.com',
    companyId: 'co-1',
    role: 'agent',
  };

  beforeEach(() => {
    usersRepository = {
      findOne: jest.fn().mockResolvedValue({
        id: 'user-1',
        email: 'user@example.com',
        role: 'agent',
        companyId: 'co-1',
        isActive: true,
        regionCodes: ['r1'],
      }),
    };
    companiesRepository = {
      findOne: jest.fn().mockResolvedValue({ id: 'co-1', isActive: true }),
    };
    strategy = new JwtStrategy(
      { getOrThrow: () => 'test-secret' } as unknown as ConfigService,
      usersRepository as unknown as Repository<User>,
      companiesRepository as unknown as Repository<Company>,
    );
  });

  it('accepts an access token', async () => {
    await expect(
      strategy.validate({ ...claims, typ: 'access' }),
    ).resolves.toEqual({
      userId: 'user-1',
      email: 'user@example.com',
      companyId: 'co-1',
      role: 'agent',
      regionCodes: ['r1'],
    });
  });

  it.each([
    ['a refresh token', { ...claims, typ: 'refresh' }],
    ['a token without a type marker', claims],
  ])('rejects %s before any lookup', async (_label, payload) => {
    await expect(strategy.validate(payload)).rejects.toThrow(
      UnauthorizedException,
    );
    expect(usersRepository.findOne).not.toHaveBeenCalled();
  });
});
