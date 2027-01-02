import { Test, TestingModule } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { getRepositoryToken } from '@nestjs/typeorm';
import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuthService } from './auth.service';
import { UsersService } from '../users/users.service';
import { CompaniesService } from '../companies/companies.service';
import { LockStateService, UNLOCKED } from '../lock/lock-state.service';
import { SystemEmailService } from '../email/system-email.service';
import { RefreshToken } from './entities/refresh-token.entity';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';

jest.mock('bcryptjs');
// Partial mock: imported modules still need the real randomUUID at load time.
jest.mock('crypto', () => ({
  ...jest.requireActual('crypto'),
  randomBytes: jest.fn(),
}));

describe('AuthService', () => {
  let service: AuthService;
  let usersService: jest.Mocked<UsersService>;
  let jwtService: jest.Mocked<JwtService>;
  let companiesService: jest.Mocked<CompaniesService>;
  let refreshTokens: { delete: jest.Mock; insert: jest.Mock };

  const mockUser = {
    id: 'user-uuid-1',
    name: 'Test Admin',
    email: 'admin@test.com',
    password: 'hashed-password',
    role: 'admin',
    companyId: 'company-uuid-1',
    regionCodes: ['dubai'],
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const mockCompany = {
    id: 'company-uuid-1',
    name: 'Test Company',
    slug: 'test-company',
    isActive: true,
    activeRegions: ['dubai', 'abu-dhabi'],
    defaultRegionCode: 'dubai',
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        {
          provide: UsersService,
          useValue: {
            findByEmail: jest.fn(),
            findByIdForAuth: jest.fn(),
            findByResetToken: jest.fn(),
            updateResetToken: jest.fn(),
            updatePassword: jest.fn(),
            findOne: jest.fn(),
            findByIdWithCompany: jest.fn(),
            findPasswordChangedAt: jest.fn().mockResolvedValue(null),
          },
        },
        {
          provide: JwtService,
          useValue: {
            sign: jest.fn().mockReturnValue('mock-jwt-token'),
            verifyAsync: jest.fn(),
            decode: jest.fn().mockReturnValue({ exp: 2000000000 }),
          },
        },
        {
          provide: getRepositoryToken(RefreshToken),
          useValue: {
            delete: jest.fn().mockResolvedValue({ affected: 1 }),
            insert: jest.fn(),
          },
        },
        {
          provide: CompaniesService,
          useValue: {
            findOne: jest.fn().mockResolvedValue(mockCompany),
          },
        },
        {
          provide: LockStateService,
          useValue: {
            getLockState: jest.fn().mockResolvedValue(UNLOCKED),
          },
        },
        {
          provide: DataSource,
          useValue: {
            transaction: jest.fn(),
          },
        },
        {
          provide: SystemEmailService,
          useValue: {
            sendWelcome: jest.fn(),
            sendPasswordReset: jest.fn(),
            sendInvite: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
    usersService = module.get(UsersService);
    jwtService = module.get(JwtService);
    companiesService = module.get(CompaniesService);
    refreshTokens = module.get(getRepositoryToken(RefreshToken));
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('validateUser', () => {
    it('returns user data without password when credentials are valid', async () => {
      usersService.findByEmail.mockResolvedValue(mockUser as any);
      (bcrypt.compare as jest.Mock).mockResolvedValue(true);

      const result = await service.validateUser(
        'admin@test.com',
        'correct-password',
      );

      expect(result).not.toHaveProperty('password');
      expect(result!.email).toBe('admin@test.com');
    });

    it('returns null when user not found', async () => {
      usersService.findByEmail.mockResolvedValue(null);

      const result = await service.validateUser(
        'notfound@test.com',
        'password',
      );

      expect(result).toBeNull();
    });

    it('returns null when password is wrong', async () => {
      usersService.findByEmail.mockResolvedValue(mockUser as any);
      (bcrypt.compare as jest.Mock).mockResolvedValue(false);

      const result = await service.validateUser(
        'admin@test.com',
        'wrong-password',
      );

      expect(result).toBeNull();
    });

    it('returns null when user is inactive', async () => {
      usersService.findByEmail.mockResolvedValue({
        ...mockUser,
        isActive: false,
      } as any);
      (bcrypt.compare as jest.Mock).mockClear();

      const result = await service.validateUser(
        'admin@test.com',
        'correct-password',
      );

      expect(result).toBeNull();
      expect(bcrypt.compare).not.toHaveBeenCalled();
    });
  });

  describe('login', () => {
    it('returns accessToken, user info, regions, and defaultRegionCode', async () => {
      const result = await service.login(mockUser);

      expect(jwtService.sign).toHaveBeenCalledWith({
        email: mockUser.email,
        sub: mockUser.id,
        companyId: mockUser.companyId,
        role: mockUser.role,
        typ: 'access',
      });
      expect(jwtService.sign).toHaveBeenCalledWith(
        { sub: mockUser.id, typ: 'refresh', jti: expect.any(String) },
        { expiresIn: '7d' },
      );
      expect(companiesService.findOne).toHaveBeenCalledWith(mockUser.companyId);
      expect(result.accessToken).toBe('mock-jwt-token');
      expect(result.user.id).toBe(mockUser.id);
      expect(result.user).not.toHaveProperty('password');
      expect(result.defaultRegionCode).toBe('dubai');
      expect(result.companyName).toBe('Test Company');
      // mockUser is an ADMIN assigned one region, so the bootstrap offers that
      // one, not both of the company's.
      expect(result.regions).toHaveLength(1);
      expect(result.regions[0].code).toBe('dubai');
      expect(result.regions[0].currency).toBe('AED');
    });

    it('stores only a hash of the refresh token id and prunes expired rows', async () => {
      await service.login(mockUser);

      const { jti } = jwtService.sign.mock.calls.find(
        ([claims]) => (claims as { typ?: string }).typ === 'refresh',
      )![0] as { jti: string };
      const row = refreshTokens.insert.mock.calls[0][0];
      expect(row.userId).toBe(mockUser.id);
      expect(row.tokenHash).toBe(
        crypto.createHash('sha256').update(jti).digest('hex'),
      );
      expect(row.tokenHash).not.toBe(jti);
      expect(row.expiresAt).toEqual(new Date(2000000000 * 1000));
      expect(refreshTokens.delete).toHaveBeenCalledWith({
        userId: mockUser.id,
        expiresAt: expect.anything(),
      });
    });

    it('gives a non-admin only the assigned regions the company still runs', async () => {
      const agent = {
        ...mockUser,
        role: 'agent',
        regionCodes: ['dubai', 'sharjah'],
      };

      const result = await service.login(agent);

      expect(result.regions).toHaveLength(1);
      expect(result.regions[0].code).toBe('dubai');
      expect(result.defaultRegionCode).toBe('dubai');
    });

    it('leaves a non-admin with no regions when nothing is assigned', async () => {
      const agent = { ...mockUser, role: 'agent', regionCodes: [] };

      const result = await service.login(agent);

      expect(result.regions).toEqual([]);
      expect(result.defaultRegionCode).toBe('dubai');
    });
  });

  describe('register', () => {
    const dto = {
      userName: 'Test User',
      email: 'user@example.com',
      password: 'Password123!',
    };
    let companyRepo: { create: jest.Mock; save: jest.Mock };
    let userRepo: { create: jest.Mock; save: jest.Mock };
    let txRefreshTokens: { delete: jest.Mock; insert: jest.Mock };
    let systemEmail: jest.Mocked<SystemEmailService>;

    beforeEach(() => {
      companyRepo = {
        create: jest.fn((v) => v),
        save: jest.fn((v) => Promise.resolve({ ...v, id: 'company-new' })),
      };
      userRepo = {
        create: jest.fn((v) => v),
        save: jest.fn((v) => Promise.resolve({ ...v, id: 'user-new' })),
      };
      txRefreshTokens = { delete: jest.fn(), insert: jest.fn() };
      const manager = {
        getRepository: jest.fn((target: unknown) => {
          if (target === RefreshToken) return txRefreshTokens;
          return target === 'Company' ? companyRepo : userRepo;
        }),
      };
      const dataSource = (service as unknown as { dataSource: DataSource })
        .dataSource as unknown as { transaction: jest.Mock };
      dataSource.transaction.mockImplementation((cb) => cb(manager));
      (bcrypt.hash as jest.Mock).mockResolvedValue('hashed');
      usersService.findByEmail.mockResolvedValue(null);
      systemEmail = (service as unknown as { systemEmail: unknown })
        .systemEmail as jest.Mocked<SystemEmailService>;
    });

    it('creates an unnamed company with no region and a generated slug', async () => {
      const result = await service.register(dto);

      const companyArg = companyRepo.create.mock.calls[0][0];
      expect(companyArg.name).toBe('');
      expect(companyArg.slug).toMatch(/^company-/);
      expect(companyArg.defaultRegionCode).toBeNull();
      expect(companyArg.activeRegions).toEqual([]);
      expect(result.regions).toEqual([]);
      expect(result.defaultRegionCode).toBe('');
      expect(result.companyName).toBe('');
      expect(result.user.role).toBe('company_admin');
    });

    it('stores the refresh token row inside the signup transaction', async () => {
      await service.register(dto);

      expect(txRefreshTokens.insert).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'user-new' }),
      );
      expect(refreshTokens.insert).not.toHaveBeenCalled();
    });

    it('sends the welcome email with the user name only', async () => {
      await service.register(dto);

      expect(systemEmail.sendWelcome).toHaveBeenCalledWith({
        email: 'user@example.com',
        name: 'Test User',
      });
    });

    it('does not fail signup when the welcome email fails', async () => {
      systemEmail.sendWelcome.mockRejectedValue(new Error('smtp down'));

      await expect(service.register(dto)).resolves.toHaveProperty(
        'accessToken',
      );
    });

    it('rejects an email that is already registered', async () => {
      usersService.findByEmail.mockResolvedValue(mockUser as any);

      await expect(service.register(dto)).rejects.toThrow(
        'Email already registered',
      );
    });
  });

  describe('refresh', () => {
    const activeUser = {
      id: 'user-uuid-1',
      email: 'admin@test.com',
      companyId: 'company-uuid-1',
      role: 'admin',
      isActive: true,
      company: { isActive: true },
    };
    const refreshClaims = {
      sub: 'user-uuid-1',
      email: 'admin@test.com',
      companyId: 'company-uuid-1',
      role: 'admin',
      typ: 'refresh',
      jti: 'old-jti',
    };
    const oldHash = crypto.createHash('sha256').update('old-jti').digest('hex');

    let transaction: jest.Mock;

    beforeEach(() => {
      jwtService.sign.mockImplementation((payload: any) =>
        payload.typ === 'refresh' ? 'new-refresh' : 'new-access',
      );
      transaction = (
        (service as unknown as { dataSource: DataSource })
          .dataSource as unknown as { transaction: jest.Mock }
      ).transaction;
      transaction.mockImplementation((cb) =>
        cb({ getRepository: () => refreshTokens }),
      );
    });

    it('rejects a refresh token issued before the last password change', async () => {
      refreshTokens.insert.mockClear();
      jwtService.verifyAsync.mockResolvedValue({
        ...refreshClaims,
        iat: 1700000000,
      });
      usersService.findByIdWithCompany.mockResolvedValue(activeUser as any);
      usersService.findPasswordChangedAt.mockResolvedValue(
        new Date(1700000001 * 1000),
      );

      await expect(service.refresh('old-refresh')).rejects.toThrow(
        UnauthorizedException,
      );
      expect(refreshTokens.insert).not.toHaveBeenCalled();
    });

    it('rotates: revokes the used token and returns a new access token and a new 7-day refresh token', async () => {
      jwtService.verifyAsync.mockResolvedValue(refreshClaims);
      usersService.findByIdWithCompany.mockResolvedValue(activeUser as any);

      const result = await service.refresh('old-refresh');

      expect(jwtService.verifyAsync).toHaveBeenCalledWith('old-refresh');
      expect(refreshTokens.delete).toHaveBeenCalledWith({
        userId: 'user-uuid-1',
        tokenHash: oldHash,
      });
      expect(result).toEqual({
        accessToken: 'new-access',
        refreshToken: 'new-refresh',
      });
      expect(jwtService.sign).toHaveBeenCalledWith({
        email: 'admin@test.com',
        sub: 'user-uuid-1',
        companyId: 'company-uuid-1',
        role: 'admin',
        typ: 'access',
      });
      expect(jwtService.sign).toHaveBeenCalledWith(
        { sub: 'user-uuid-1', typ: 'refresh', jti: expect.any(String) },
        { expiresIn: '7d' },
      );
      const newRow = refreshTokens.insert.mock.calls[0][0];
      expect(newRow.tokenHash).not.toBe(oldHash);
    });

    it('revokes and issues inside one transaction, so a failed insert keeps the old token', async () => {
      jwtService.verifyAsync.mockResolvedValue(refreshClaims);
      usersService.findByIdWithCompany.mockResolvedValue(activeUser as any);
      refreshTokens.insert.mockRejectedValue(new Error('connection lost'));

      await expect(service.refresh('old-refresh')).rejects.toThrow(
        'connection lost',
      );
      expect(transaction).toHaveBeenCalledTimes(1);
      expect(refreshTokens.delete).toHaveBeenCalledWith({
        userId: 'user-uuid-1',
        tokenHash: oldHash,
      });
    });

    it('rejects a revoked, already used or unknown refresh token', async () => {
      jwtService.verifyAsync.mockResolvedValue(refreshClaims);
      refreshTokens.delete.mockResolvedValue({ affected: 0 });

      await expect(service.refresh('old-refresh')).rejects.toThrow(
        UnauthorizedException,
      );
      expect(usersService.findByIdWithCompany).not.toHaveBeenCalled();
      expect(jwtService.sign).not.toHaveBeenCalled();
      expect(refreshTokens.insert).not.toHaveBeenCalled();
    });

    it.each([
      ['an access token', { sub: 'user-uuid-1', typ: 'access', jti: 'j' }],
      ['a token without a type marker', { sub: 'user-uuid-1', jti: 'j' }],
      ['a refresh token without an id', { sub: 'user-uuid-1', typ: 'refresh' }],
    ])('rejects %s', async (_label, claims) => {
      jwtService.verifyAsync.mockResolvedValue(claims);

      await expect(service.refresh('token')).rejects.toThrow(
        UnauthorizedException,
      );
      expect(refreshTokens.delete).not.toHaveBeenCalled();
      expect(usersService.findByIdWithCompany).not.toHaveBeenCalled();
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('rejects an expired or invalid refresh token', async () => {
      jwtService.verifyAsync.mockRejectedValue(new Error('jwt expired'));

      await expect(service.refresh('token')).rejects.toThrow(
        UnauthorizedException,
      );
      expect(refreshTokens.delete).not.toHaveBeenCalled();
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it.each([
      ['a missing user', null],
      ['an inactive user', { ...activeUser, isActive: false }],
      ['an inactive company', { ...activeUser, company: { isActive: false } }],
    ])('rejects %s', async (_label, user) => {
      jwtService.verifyAsync.mockResolvedValue(refreshClaims);
      usersService.findByIdWithCompany.mockResolvedValue(user as any);

      await expect(service.refresh('token')).rejects.toThrow(
        UnauthorizedException,
      );
      expect(jwtService.sign).not.toHaveBeenCalled();
    });
  });

  describe('logout', () => {
    it('revokes the given refresh token', async () => {
      jwtService.verifyAsync.mockResolvedValue({
        sub: 'user-uuid-1',
        typ: 'refresh',
        jti: 'old-jti',
      });

      const result = await service.logout('old-refresh');

      expect(refreshTokens.delete).toHaveBeenCalledWith({
        userId: 'user-uuid-1',
        tokenHash: crypto.createHash('sha256').update('old-jti').digest('hex'),
      });
      expect(result.message).toBe('Logged out successfully');
    });

    it.each([
      ['an invalid token', null],
      ['an access token', { sub: 'user-uuid-1', typ: 'access', jti: 'j' }],
    ])('succeeds without revoking for %s', async (_label, claims) => {
      if (claims) jwtService.verifyAsync.mockResolvedValue(claims);
      else jwtService.verifyAsync.mockRejectedValue(new Error('invalid'));

      const result = await service.logout('token');

      expect(refreshTokens.delete).not.toHaveBeenCalled();
      expect(result.message).toBe('Logged out successfully');
    });
  });

  describe('forgotPassword', () => {
    const fakeToken = 'a'.repeat(64);

    beforeEach(() => {
      (crypto.randomBytes as jest.Mock).mockReturnValue({
        toString: () => fakeToken,
      });
    });

    it('generates token and saves it when email exists', async () => {
      usersService.findByEmail.mockResolvedValue(mockUser as any);

      const result = await service.forgotPassword('admin@test.com');

      expect(usersService.findByEmail).toHaveBeenCalledWith('admin@test.com');
      expect(usersService.updateResetToken).toHaveBeenCalledWith(
        mockUser.id,
        fakeToken,
        expect.any(Date),
      );
      expect(result.message).toContain('If the email exists');
    });

    it('returns success even when email does not exist (no leak)', async () => {
      usersService.findByEmail.mockResolvedValue(null);

      const result = await service.forgotPassword('unknown@test.com');

      expect(usersService.updateResetToken).not.toHaveBeenCalled();
      expect(result.message).toContain('If the email exists');
    });

    it('sets token expiry to approximately 1 hour from now', async () => {
      usersService.findByEmail.mockResolvedValue(mockUser as any);

      await service.forgotPassword('admin@test.com');

      const savedExpiry = (usersService.updateResetToken as jest.Mock).mock
        .calls[0][2] as Date;
      const diffMs = savedExpiry.getTime() - Date.now();
      // Should be roughly 1 hour (3600000ms), allow 5 second tolerance
      expect(diffMs).toBeGreaterThan(3595000);
      expect(diffMs).toBeLessThanOrEqual(3600000);
    });
  });

  describe('changePassword', () => {
    beforeEach(() => {
      usersService.updatePassword.mockClear();
      usersService.findByIdForAuth.mockResolvedValue(mockUser as any);
      (bcrypt.hash as jest.Mock).mockResolvedValue('new-hashed-password');
    });

    it('stores the new password before issuing a new token pair', async () => {
      (bcrypt.compare as jest.Mock).mockResolvedValue(true);

      const result = await service.changePassword(
        'user-uuid-1',
        'current-password',
        'NewPass123!',
      );

      expect(bcrypt.compare).toHaveBeenCalledWith(
        'current-password',
        'hashed-password',
      );
      expect(usersService.updatePassword).toHaveBeenCalledWith(
        'user-uuid-1',
        'new-hashed-password',
      );
      // Issued first, the new refresh token would be revoked with the old ones.
      expect(
        usersService.updatePassword.mock.invocationCallOrder[0],
      ).toBeLessThan(refreshTokens.insert.mock.invocationCallOrder[0]);
      expect(result).toEqual({
        accessToken: 'mock-jwt-token',
        refreshToken: 'mock-jwt-token',
      });
    });

    it('rejects a wrong current password with a 400 and changes nothing', async () => {
      (bcrypt.compare as jest.Mock).mockResolvedValue(false);

      await expect(
        service.changePassword('user-uuid-1', 'wrong', 'NewPass123!'),
      ).rejects.toThrow(BadRequestException);
      expect(usersService.updatePassword).not.toHaveBeenCalled();
      expect(refreshTokens.insert).not.toHaveBeenCalled();
    });

    it.each([
      ['a deactivated user', { ...mockUser, isActive: false }],
      ['a missing user', null],
    ])('rejects %s and changes nothing', async (_label, user) => {
      usersService.findByIdForAuth.mockResolvedValue(user as any);

      await expect(
        service.changePassword('user-uuid-1', 'current', 'NewPass123!'),
      ).rejects.toThrow(UnauthorizedException);
      expect(usersService.updatePassword).not.toHaveBeenCalled();
    });

    it('rejects an account without a password', async () => {
      usersService.findByIdForAuth.mockResolvedValue({
        ...mockUser,
        password: null,
      } as any);

      await expect(
        service.changePassword('user-uuid-1', 'anything', 'NewPass123!'),
      ).rejects.toThrow(BadRequestException);
      expect(usersService.updatePassword).not.toHaveBeenCalled();
    });
  });

  describe('resetPassword', () => {
    const validToken = 'valid-reset-token';
    const futureDate = new Date(Date.now() + 60 * 60 * 1000);
    const pastDate = new Date(Date.now() - 60 * 60 * 1000);

    it('resets password when token is valid and not expired', async () => {
      usersService.findByResetToken.mockResolvedValue({
        id: 'user-uuid-1',
        email: 'admin@test.com',
        resetPasswordToken: validToken,
        resetPasswordExpires: futureDate,
      } as any);
      (bcrypt.hash as jest.Mock).mockResolvedValue('new-hashed-password');

      const result = await service.resetPassword(validToken, 'NewPass123!');

      expect(usersService.findByResetToken).toHaveBeenCalledWith(validToken);
      expect(bcrypt.hash).toHaveBeenCalledWith('NewPass123!', 12);
      expect(usersService.updatePassword).toHaveBeenCalledWith(
        'user-uuid-1',
        'new-hashed-password',
      );
      expect(usersService.updateResetToken).toHaveBeenCalledWith(
        'user-uuid-1',
        null,
        null,
      );
      expect(result.message).toContain('reset successfully');
    });

    it('throws BadRequestException when token not found', async () => {
      usersService.findByResetToken.mockResolvedValue(null);

      await expect(
        service.resetPassword('bad-token', 'NewPass123!'),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws BadRequestException when token is expired', async () => {
      usersService.findByResetToken.mockResolvedValue({
        id: 'user-uuid-1',
        email: 'admin@test.com',
        resetPasswordToken: validToken,
        resetPasswordExpires: pastDate,
      } as any);

      await expect(
        service.resetPassword(validToken, 'NewPass123!'),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws BadRequestException when resetPasswordExpires is null', async () => {
      usersService.findByResetToken.mockResolvedValue({
        id: 'user-uuid-1',
        email: 'admin@test.com',
        resetPasswordToken: validToken,
        resetPasswordExpires: null,
      } as any);

      await expect(
        service.resetPassword(validToken, 'NewPass123!'),
      ).rejects.toThrow(BadRequestException);
    });

    it('clears token fields after successful reset', async () => {
      usersService.findByResetToken.mockResolvedValue({
        id: 'user-uuid-1',
        email: 'admin@test.com',
        resetPasswordToken: validToken,
        resetPasswordExpires: futureDate,
      } as any);
      (bcrypt.hash as jest.Mock).mockResolvedValue('new-hashed-password');

      await service.resetPassword(validToken, 'NewPass123!');

      expect(usersService.updateResetToken).toHaveBeenCalledWith(
        'user-uuid-1',
        null,
        null,
      );
    });
  });

  describe('impersonateLogin', () => {
    it('returns full login-shape response with impersonatedBy in token', async () => {
      const impersonateUser = {
        email: 'agent@company.com',
        sub: 'agent-uuid-1',
        name: 'Jane Agent',
        companyId: 'company-uuid-1',
        role: 'agent',
        regionCodes: ['dubai'],
      };

      companiesService.findOne.mockResolvedValue(mockCompany as any);
      jwtService.sign.mockReturnValue('impersonate-jwt-token');

      const result = await service.impersonateLogin(
        impersonateUser,
        'admin-uuid-1',
      );

      expect(jwtService.sign).toHaveBeenCalledWith(
        expect.objectContaining({
          email: 'agent@company.com',
          sub: 'agent-uuid-1',
          companyId: 'company-uuid-1',
          role: 'agent',
          impersonatedBy: 'admin-uuid-1',
        }),
      );
      expect(result.user).toEqual({
        id: 'agent-uuid-1',
        name: 'Jane Agent',
        email: 'agent@company.com',
        role: 'agent',
        companyId: 'company-uuid-1',
      });
      expect(result.accessToken).toBe('impersonate-jwt-token');
      expect(result).not.toHaveProperty('refreshToken');
      expect(refreshTokens.insert).not.toHaveBeenCalled();
      expect(result.defaultRegionCode).toBe('dubai');
      expect(result.regions).toBeDefined();
    });

    it('returns empty regions when user has no companyId', async () => {
      const impersonateUser = {
        email: 'super@admin.com',
        sub: 'super-uuid-1',
        name: 'Super Admin',
        companyId: null,
        role: 'super_admin',
        regionCodes: [],
      };

      const result = await service.impersonateLogin(
        impersonateUser,
        'admin-uuid-1',
      );

      expect(companiesService.findOne).not.toHaveBeenCalled();
      expect(result.regions).toEqual([]);
      expect(result.defaultRegionCode).toBe('');
    });
  });

  describe('getBootstrap', () => {
    const WA_VARS = [
      'WHATSAPP_APP_ID',
      'WHATSAPP_ES_CONFIG_ID',
      'WHATSAPP_APP_SECRET',
      'WHATSAPP_VERIFY_TOKEN',
      'WHATSAPP_TOKEN_ENC_KEY',
    ];
    const originalWaEnv: Record<string, string | undefined> = {};

    beforeEach(() => {
      for (const name of WA_VARS) {
        originalWaEnv[name] = process.env[name];
        delete process.env[name];
      }
    });

    afterEach(() => {
      for (const name of WA_VARS) {
        if (originalWaEnv[name] === undefined) delete process.env[name];
        else process.env[name] = originalWaEnv[name];
      }
    });

    it('returns fresh user, regions, defaultRegionCode, and subscriptionTier', async () => {
      usersService.findOne.mockResolvedValue(mockUser as any);
      companiesService.findOne.mockResolvedValue({
        ...mockCompany,
        subscriptionTier: 'PRO',
      } as any);

      const result = await service.getBootstrap(
        'user-uuid-1',
        'company-uuid-1',
      );

      expect(usersService.findOne).toHaveBeenCalledWith(
        'user-uuid-1',
        'company-uuid-1',
      );
      expect(result.user).toEqual({
        id: 'user-uuid-1',
        name: 'Test Admin',
        email: 'admin@test.com',
        role: 'admin',
        companyId: 'company-uuid-1',
      });
      expect(result.regions).toBeDefined();
      expect(result.defaultRegionCode).toBe('dubai');
      expect(result.subscriptionTier).toBe('PRO');
      expect(result.lockState).toEqual(UNLOCKED);
      expect(result.whatsappConfigured).toBe(false);
    });

    it('returns empty regions and null subscriptionTier for a super admin with no companyId', async () => {
      usersService.findOne.mockResolvedValue({
        ...mockUser,
        companyId: null,
      } as any);

      const result = await service.getBootstrap('super-uuid-1', null);

      expect(usersService.findOne).toHaveBeenCalledWith(
        'super-uuid-1',
        undefined,
      );
      expect(companiesService.findOne).not.toHaveBeenCalled();
      expect(result.regions).toEqual([]);
      expect(result.defaultRegionCode).toBe('');
      expect(result.companyName).toBeNull();
      expect(result.subscriptionTier).toBeNull();
      expect(result.lockState).toBeNull();
      expect(result.whatsappConfigured).toBe(false);
    });

    it('returns whatsappConfigured true for a super admin with no company when server env is set', async () => {
      process.env.WHATSAPP_APP_ID = 'app-id';
      process.env.WHATSAPP_ES_CONFIG_ID = 'config-id';
      process.env.WHATSAPP_APP_SECRET = 'app-secret';
      process.env.WHATSAPP_VERIFY_TOKEN = 'verify-token';
      process.env.WHATSAPP_TOKEN_ENC_KEY =
        '6wIs5lzCXCFzhDBpG23mDtzxxTtQVEZaoUKEWLd5mdw=';
      usersService.findOne.mockResolvedValue({
        ...mockUser,
        companyId: null,
      } as any);

      const result = await service.getBootstrap('super-uuid-1', null);

      expect(result.whatsappConfigured).toBe(true);
    });
  });
});
