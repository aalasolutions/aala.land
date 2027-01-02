import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import {
  DataSource,
  Repository,
  Not,
  IsNull,
  getMetadataArgsStorage,
} from 'typeorm';
import {
  NotFoundException,
  ConflictException,
  ForbiddenException,
  BadRequestException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { UsersService } from './users.service';
import { User, AuthProvider } from './entities/user.entity';
import { Role } from '@shared/enums/roles.enum';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import { SystemEmailService } from '../email/system-email.service';
import {
  Company,
  SubscriptionTier,
} from '../companies/entities/company.entity';
import { Commission } from '../commissions/entities/commission.entity';
import { BillingService } from '../billing/billing.service';
import { UserReassignmentService } from './reassignment/user-reassignment.service';
import { WhatsappSignupService } from '../whatsapp/whatsapp-signup.service';
import { WhatsappGateway } from '../whatsapp/whatsapp.gateway';
import { NotificationsGateway } from '../notifications/notifications.gateway';
import { OWNERSHIP_TRANSFER_RECORDER } from './reassignment/ownership-transfer-recorder';
import { RecordHistoryService } from '../record-history/record-history.service';
import { RecordHistoryAction } from '../record-history/entities/record-history.entity';
import { RefreshToken } from '../auth/entities/refresh-token.entity';

jest.mock('bcryptjs');
// Partial mock: imported modules still need the real randomUUID at load time.
jest.mock('crypto', () => ({
  ...jest.requireActual('crypto'),
  randomBytes: jest.fn(),
}));

// The transactional EntityManager. Reads (findOne/count/find/getRepository)
// delegate to the same repo mocks the tests already drive, so existing
// mockResolvedValueOnce sequencing keeps working now that create/invite/removal
// run inside withCompanyLock. Writes (update/delete/query/create/save) are the
// manager's own spies; create/save delegate to the User repo so behavior mocks
// and call-order assertions on repo.save still hold.
let managerMock: {
  update: jest.Mock;
  delete: jest.Mock;
  query: jest.Mock;
  findOne: jest.Mock;
  count: jest.Mock;
  find: jest.Mock;
  create: jest.Mock;
  save: jest.Mock;
  insert: jest.Mock;
  getRepository: jest.Mock;
};
let commissionRepoMock: { count: jest.Mock };
let dataSourceMock: { transaction: jest.Mock; getRepository: jest.Mock };
let transactionCommitted: jest.Mock;
let billingServiceMock: {
  reserveSeat: jest.Mock;
  setSeatQuantity: jest.Mock;
  decrementSeat: jest.Mock;
  getLiveSeatQuantity: jest.Mock;
};
let reassignmentServiceMock: {
  reassignOwnedRecords: jest.Mock;
};
let whatsappServiceMock: { disconnect: jest.Mock };
let whatsappGatewayMock: { disconnectUser: jest.Mock };
let notificationsGatewayMock: { disconnectUser: jest.Mock };
let recordHistoryMock: { record: jest.Mock; resolveActorName: jest.Mock };

const emptyReport = {
  fromUserId: 'user-uuid-2',
  toUserId: 'user-uuid-3',
  reason: 'left',
  entities: [],
};

const withoutCredentials = (user: object) => ({
  ...user,
  password: undefined,
  resetPasswordToken: undefined,
  resetPasswordExpires: undefined,
  passwordChangedAt: undefined,
});

describe('UsersService', () => {
  let service: UsersService;
  let refreshTokenRepoMock: { delete: jest.Mock };
  let repo: jest.Mocked<Repository<User>>;
  let companyRepo: jest.Mocked<Pick<Repository<Company>, 'findOne' | 'update'>>;
  let systemEmail: jest.Mocked<
    Pick<SystemEmailService, 'sendInvite' | 'sendMemberAdded'>
  >;
  let billingService: jest.Mocked<
    Pick<BillingService, 'reserveSeat' | 'setSeatQuantity'>
  >;

  const companyId = 'company-uuid-1';

  const mockUser: User = {
    id: 'user-uuid-1',
    name: 'Test Agent',
    email: 'agent@test.com',
    password: 'hashed-password',
    googleId: null,
    authProvider: AuthProvider.LOCAL,
    role: Role.AGENT,
    companyId,
    phone: null,
    preferredLanguage: 'en',
    dateFormat: 'DD/MM/YYYY',
    timezone: 'Asia/Dubai',
    lastLoginAt: null,
    isActive: true,
    deletedAt: null,
    mustChangePassword: false,
    passwordChangedAt: null,
    resetPasswordToken: null,
    resetPasswordExpires: null,
    emailPreferences: {
      billing: true,
      productUpdates: true,
      statsDigest: true,
    },
    createdAt: new Date(),
    updatedAt: new Date(),
    company: null as any,
    regionCodes: [],
  };

  const targetUser = {
    ...mockUser,
    id: 'user-uuid-2',
    role: Role.AGENT,
    isActive: true,
  };
  const reassignee = {
    ...mockUser,
    id: 'user-uuid-3',
    role: Role.AGENT,
    isActive: true,
  };
  const removeDto = { reassignToUserId: 'user-uuid-3', reason: 'left' };

  const freeCompany = {
    id: companyId,
    subscriptionTier: SubscriptionTier.FREE,
    maxUsers: 1,
    purchasedSeats: 1,
    billingSubscriptionId: null,
  } as unknown as Company;
  const proCompany = {
    id: companyId,
    subscriptionTier: SubscriptionTier.PRO,
    maxUsers: 999,
    purchasedSeats: 5,
    billingSubscriptionId: 'sub_123',
    billingCustomerId: 'cus_123',
  } as unknown as Company;
  const proCompanyNoSub = {
    ...proCompany,
    billingSubscriptionId: null,
  } as unknown as Company;

  // Removal flows resolve the lock company id from the requester's own company
  // when present (the COMPANY_ADMIN case these tests use), so no pre-lock read
  // happens; only the locked target + reassignee loads hit repo.findOne, and the
  // company load hits companyRepo.findOne. (A SUPER_ADMIN caller with no company
  // context would add one pre-lock repo.findOne to resolve the target's company.)
  function primeRemovalLookups(
    company: Company,
    target = targetUser,
    recipient = reassignee,
  ) {
    repo.findOne
      .mockResolvedValueOnce(target as User) // locked target load
      .mockResolvedValueOnce(recipient as User); // locked reassignee load
    companyRepo.findOne.mockResolvedValue(company as Company);
  }

  beforeEach(async () => {
    jest.clearAllMocks();

    const userRepoMock = {
      findOne: jest.fn(),
      findAndCount: jest.fn(),
      find: jest.fn(),
      count: jest.fn(),
      create: jest.fn(),
      save: jest.fn(),
      remove: jest.fn(),
      update: jest.fn(),
    };
    const companyRepoMock = { findOne: jest.fn(), update: jest.fn() };
    commissionRepoMock = { count: jest.fn().mockResolvedValue(0) };

    // manager reads delegate to the repo mocks by entity type; writes are the
    // manager's own spies (removal tests assert on manager.update/delete/query).
    managerMock = {
      update: jest.fn(),
      delete: jest.fn(),
      query: jest.fn().mockResolvedValue(undefined),
      findOne: jest.fn((entity: unknown, opts: unknown) =>
        entity === Company
          ? companyRepoMock.findOne(opts)
          : userRepoMock.findOne(opts),
      ),
      count: jest.fn((_entity: unknown, opts: unknown) =>
        userRepoMock.count(opts),
      ),
      find: jest.fn((_entity: unknown, opts: unknown) =>
        userRepoMock.find(opts),
      ),
      create: jest.fn((_entity: unknown, x: unknown) => userRepoMock.create(x)),
      save: jest.fn((x: unknown) => userRepoMock.save(x)),
      insert: jest.fn(),
      getRepository: jest.fn().mockReturnValue(commissionRepoMock),
    };
    transactionCommitted = jest.fn();
    dataSourceMock = {
      transaction: jest.fn(async (cb: (m: unknown) => Promise<unknown>) => {
        const result = await cb(managerMock);
        transactionCommitted();
        return result;
      }),
      getRepository: jest.fn().mockReturnValue(commissionRepoMock),
    };
    billingServiceMock = {
      reserveSeat: jest.fn().mockResolvedValue(null),
      setSeatQuantity: jest.fn().mockResolvedValue({}),
      decrementSeat: jest.fn().mockResolvedValue(null),
      getLiveSeatQuantity: jest.fn().mockResolvedValue(0),
    };
    reassignmentServiceMock = {
      reassignOwnedRecords: jest.fn().mockResolvedValue(emptyReport),
    };
    whatsappServiceMock = {
      disconnect: jest.fn().mockResolvedValue({ success: true }),
    };
    whatsappGatewayMock = { disconnectUser: jest.fn() };
    notificationsGatewayMock = { disconnectUser: jest.fn() };
    recordHistoryMock = {
      record: jest.fn().mockResolvedValue(undefined),
      resolveActorName: jest.fn().mockResolvedValue('Requester Name'),
    };

    refreshTokenRepoMock = { delete: jest.fn().mockResolvedValue({}) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UsersService,
        {
          provide: getRepositoryToken(User),
          useValue: userRepoMock,
        },
        {
          provide: getRepositoryToken(Company),
          useValue: companyRepoMock,
        },
        {
          provide: getRepositoryToken(RefreshToken),
          useValue: refreshTokenRepoMock,
        },
        {
          provide: DataSource,
          useValue: dataSourceMock,
        },
        {
          provide: BillingService,
          useValue: billingServiceMock,
        },
        {
          provide: UserReassignmentService,
          useValue: reassignmentServiceMock,
        },
        {
          provide: WhatsappSignupService,
          useValue: whatsappServiceMock,
        },
        {
          provide: WhatsappGateway,
          useValue: whatsappGatewayMock,
        },
        {
          provide: NotificationsGateway,
          useValue: notificationsGatewayMock,
        },
        {
          provide: RecordHistoryService,
          useValue: recordHistoryMock,
        },
        {
          provide: OWNERSHIP_TRANSFER_RECORDER,
          useValue: undefined,
        },
        {
          provide: SystemEmailService,
          useValue: {
            sendInvite: jest.fn().mockResolvedValue(undefined),
            sendMemberAdded: jest.fn().mockResolvedValue(undefined),
          },
        },
      ],
    }).compile();

    service = module.get<UsersService>(UsersService);
    repo = module.get(getRepositoryToken(User));
    companyRepo = module.get(getRepositoryToken(Company));
    systemEmail = module.get(SystemEmailService);
    billingService = module.get(BillingService);

    (bcrypt.hash as jest.Mock).mockResolvedValue('hashed-password');
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('create', () => {
    it('creates a user with hashed password', async () => {
      repo.findOne.mockResolvedValue(null);
      repo.create.mockReturnValue(mockUser);
      repo.save.mockResolvedValue(mockUser);
      const mockCompany = {
        id: companyId,
        subscriptionTier: 'FREE',
        maxUsers: 5,
      } as any;
      companyRepo.findOne.mockResolvedValue(mockCompany);
      repo.count.mockResolvedValue(2);

      const dto = {
        name: 'Test Agent',
        email: 'agent@test.com',
        password: 'pass123',
        companyId,
        role: Role.AGENT,
      };
      const result = await service.create(
        dto as any,
        companyId,
        Role.COMPANY_ADMIN,
      );

      expect(bcrypt.hash).toHaveBeenCalledWith('pass123', 12);
      expect(result).toEqual(withoutCredentials(mockUser));
      expect(result).not.toHaveProperty('password', 'hashed-password');
    });

    it('emails the added member, without the password', async () => {
      repo.findOne.mockResolvedValue(null);
      repo.create.mockReturnValue(mockUser);
      repo.save.mockResolvedValue(mockUser);
      companyRepo.findOne.mockResolvedValue({
        id: companyId,
        name: 'Acme Realty',
        subscriptionTier: 'FREE',
        maxUsers: 5,
      } as any);
      repo.count.mockResolvedValue(2);

      await service.create(
        {
          name: 'Test Agent',
          email: 'agent@test.com',
          password: 'pass123',
          companyId,
          role: Role.AGENT,
        } as any,
        companyId,
        Role.COMPANY_ADMIN,
      );
      await new Promise((resolve) => setImmediate(resolve));

      expect(systemEmail.sendMemberAdded).toHaveBeenCalledWith(
        { email: mockUser.email, name: mockUser.name },
        mockUser.role,
        'Acme Realty',
      );
    });

    it('still returns the user when the member added email fails', async () => {
      repo.findOne.mockResolvedValue(null);
      repo.create.mockReturnValue(mockUser);
      repo.save.mockResolvedValue(mockUser);
      companyRepo.findOne.mockResolvedValue({
        id: companyId,
        subscriptionTier: 'FREE',
        maxUsers: 5,
      } as any);
      repo.count.mockResolvedValue(2);
      systemEmail.sendMemberAdded.mockRejectedValue(new Error('smtp down'));

      const result = await service.create(
        {
          name: 'Test Agent',
          email: 'agent@test.com',
          password: 'pass123',
          companyId,
          role: Role.AGENT,
        } as any,
        companyId,
        Role.COMPANY_ADMIN,
      );
      await new Promise((resolve) => setImmediate(resolve));

      expect(result).toEqual(withoutCredentials(mockUser));
    });

    it('sends no member added email when the add fails', async () => {
      repo.findOne.mockResolvedValue(mockUser);
      companyRepo.findOne.mockResolvedValue({
        id: companyId,
        subscriptionTier: 'FREE',
        maxUsers: 5,
      } as any);

      await expect(
        service.create(
          {
            name: 'Test',
            email: 'agent@test.com',
            password: 'pass123',
            companyId,
            role: Role.AGENT,
          } as any,
          companyId,
          Role.COMPANY_ADMIN,
        ),
      ).rejects.toThrow(ConflictException);
      expect(systemEmail.sendMemberAdded).not.toHaveBeenCalled();
    });

    it('throws ConflictException when email already exists', async () => {
      repo.findOne.mockResolvedValue(mockUser);
      const mockCompany = {
        id: companyId,
        subscriptionTier: 'FREE',
        maxUsers: 5,
      } as any;
      companyRepo.findOne.mockResolvedValue(mockCompany);

      const dto = {
        name: 'Test',
        email: 'agent@test.com',
        password: 'pass123',
        companyId,
        role: Role.AGENT,
      };
      await expect(
        service.create(dto as any, companyId, Role.COMPANY_ADMIN),
      ).rejects.toThrow(ConflictException);
    });

    it('throws ForbiddenException when assigning a role equal to requester role', async () => {
      const dto = {
        name: 'Test',
        email: 'new@test.com',
        password: 'pass123',
        companyId,
        role: Role.ADMIN,
      };
      await expect(
        service.create(dto as any, companyId, Role.ADMIN),
      ).rejects.toThrow(ForbiddenException);
    });

    it('throws ForbiddenException when assigning a role higher than requester role', async () => {
      const dto = {
        name: 'Test',
        email: 'new@test.com',
        password: 'pass123',
        companyId,
        role: Role.COMPANY_ADMIN,
      };
      await expect(
        service.create(dto as any, companyId, Role.ADMIN),
      ).rejects.toThrow(ForbiddenException);
    });

    it('allows SUPER_ADMIN to assign any role including equal privilege', async () => {
      repo.findOne.mockResolvedValue(null);
      const superAdminUser = { ...mockUser, role: Role.SUPER_ADMIN };
      repo.create.mockReturnValue(superAdminUser);
      repo.save.mockResolvedValue(superAdminUser);
      const mockCompany = {
        id: companyId,
        subscriptionTier: 'PRO',
        maxUsers: 999,
      } as any;
      companyRepo.findOne.mockResolvedValue(mockCompany);
      repo.count.mockResolvedValue(2);

      const dto = {
        name: 'Another SA',
        email: 'sa2@test.com',
        password: 'pass123',
        companyId,
        role: Role.SUPER_ADMIN,
      };
      await expect(
        service.create(dto as any, companyId, Role.SUPER_ADMIN),
      ).resolves.not.toThrow();
    });
  });

  describe('findAll', () => {
    const mockAdmin: User = {
      ...mockUser,
      id: 'admin-uuid',
      role: Role.ADMIN,
      name: 'Test Admin',
      email: 'admin@test.com',
    };
    const mockSuperAdmin: User = {
      ...mockUser,
      id: 'super-uuid',
      role: Role.SUPER_ADMIN,
      name: 'Super Admin',
      email: 'super@test.com',
      companyId: null as any,
    };

    it('returns paginated users for company', async () => {
      repo.findAndCount.mockResolvedValue([[mockUser], 1]);

      const result = await service.findAll(companyId, 1, 20);

      expect(repo.findAndCount).toHaveBeenCalledWith({
        where: { companyId, role: Not(Role.SUPER_ADMIN), deletedAt: IsNull() },
        skip: 0,
        take: 20,
        order: { createdAt: 'DESC' },
      });
      expect(result.data).toEqual([{ ...mockUser, regionCodes: [] }]);
      expect(result.total).toBe(1);
      expect(result.page).toBe(1);
    });

    it('excludes SUPER_ADMIN users for normal company queries', async () => {
      repo.findAndCount.mockResolvedValue([[mockUser, mockAdmin], 2]);

      await service.findAll(companyId, 1, 20);

      expect(repo.findAndCount).toHaveBeenCalledWith({
        where: { companyId, role: Not(Role.SUPER_ADMIN), deletedAt: IsNull() },
        skip: 0,
        take: 20,
        order: { createdAt: 'DESC' },
      });
    });

    it('returns all users across companies for SUPER_ADMIN', async () => {
      repo.findAndCount.mockResolvedValue([[mockUser, mockSuperAdmin], 2]);

      const result = await service.findAll(undefined as any, 1, 20);

      expect(repo.findAndCount).toHaveBeenCalledWith({
        where: { deletedAt: IsNull() },
        relations: ['company'],
        skip: 0,
        take: 20,
        order: { createdAt: 'DESC' },
      });
      expect(result.data.length).toBe(2);
      expect(
        result.data.every(
          (u) => u.role !== Role.SUPER_ADMIN || u.companyId == null,
        ),
      ).toBe(true);
    });
  });

  describe('findOne', () => {
    it('returns user when found within company', async () => {
      repo.findOne.mockResolvedValue(mockUser);

      const result = await service.findOne('user-uuid-1', companyId);

      expect(repo.findOne).toHaveBeenCalledWith({
        where: { id: 'user-uuid-1', deletedAt: IsNull(), companyId },
      });
      expect(result).toEqual(mockUser);
    });

    it('throws NotFoundException when user not found', async () => {
      repo.findOne.mockResolvedValue(null);

      await expect(service.findOne('bad-id', companyId)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('throws NotFoundException when user belongs to different company', async () => {
      repo.findOne.mockResolvedValue(null);

      await expect(
        service.findOne('user-uuid-1', 'other-company'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('login lookups', () => {
    it('select the assigned regions, which the login response is built from', async () => {
      repo.findOne.mockResolvedValue(mockUser);

      await service.findByEmail('user@example.com');
      await service.findByGoogleId('google-1');

      for (const [options] of repo.findOne.mock.calls) {
        expect((options as { select: string[] }).select).toContain(
          'regionCodes',
        );
      }
    });
  });

  describe('update', () => {
    const mockCompanyAdmin: User = {
      ...mockUser,
      id: 'ca-uuid',
      role: Role.COMPANY_ADMIN,
      name: 'Company Admin',
      email: 'ca@test.com',
      companyId,
    };

    it('updates user fields for same company users', async () => {
      repo.findOne.mockResolvedValue(mockUser);
      repo.save.mockResolvedValue({ ...mockUser, name: 'Updated Name' });

      const result = await service.update(
        'user-uuid-1',
        companyId,
        { name: 'Updated Name' } as any,
        Role.COMPANY_ADMIN,
        'ca-uuid',
      );

      expect(result.name).toBe('Updated Name');
    });

    it('hashes new password if provided', async () => {
      repo.findOne.mockResolvedValue(mockUser);
      repo.save.mockResolvedValue(mockUser);

      await service.update(
        'user-uuid-1',
        companyId,
        { password: 'new-password' } as any,
        Role.COMPANY_ADMIN,
        'ca-uuid',
      );

      expect(bcrypt.hash).toHaveBeenCalledWith('new-password', 12);
      expect(repo.save).toHaveBeenCalledWith(
        expect.objectContaining({ passwordChangedAt: expect.any(Date) }),
      );
      expect(refreshTokenRepoMock.delete).toHaveBeenCalledWith({
        userId: 'user-uuid-1',
      });
      expect(whatsappGatewayMock.disconnectUser).toHaveBeenCalledWith(
        'user-uuid-1',
      );
    });

    it('refuses a self password change, which needs the current password', async () => {
      repo.findOne.mockResolvedValue(mockUser);

      await expect(
        service.update(
          'user-uuid-1',
          companyId,
          { password: 'new-password' } as any,
          Role.COMPANY_ADMIN,
          'user-uuid-1',
        ),
      ).rejects.toThrow(BadRequestException);
      expect(repo.save).not.toHaveBeenCalled();
    });

    it.each([
      ['its own id in another letter case', 'USER-UUID-1', 'new-password'],
      ['a null password', 'user-uuid-1', null],
    ])(
      'refuses a self password change through %s',
      async (_l, id, password) => {
        repo.findOne.mockResolvedValue({ ...mockUser });

        await expect(
          service.update(
            id,
            undefined,
            { password } as any,
            Role.SUPER_ADMIN,
            'user-uuid-1',
          ),
        ).rejects.toThrow(BadRequestException);
        expect(repo.save).not.toHaveBeenCalled();
      },
    );

    it('refuses to blank another user password', async () => {
      repo.findOne.mockResolvedValue({ ...mockUser });

      await expect(
        service.update(
          'user-uuid-1',
          companyId,
          { password: null } as any,
          Role.COMPANY_ADMIN,
          'ca-uuid',
        ),
      ).rejects.toThrow(BadRequestException);
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('keeps refresh tokens when the password is unchanged', async () => {
      repo.findOne.mockResolvedValue(mockUser);
      repo.save.mockResolvedValue(mockUser);

      await service.update(
        'user-uuid-1',
        companyId,
        { name: 'Updated Name' } as any,
        Role.COMPANY_ADMIN,
        'ca-uuid',
      );

      expect(refreshTokenRepoMock.delete).not.toHaveBeenCalled();
    });

    it('throws ForbiddenException when trying to assign a role <= requester role', async () => {
      repo.findOne.mockResolvedValue(mockUser);

      await expect(
        service.update(
          'user-uuid-1',
          companyId,
          { role: Role.MANAGER } as any,
          Role.AGENT,
          'agent-uuid',
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('allows SUPER_ADMIN to update any user role (except SUPER_ADMIN)', async () => {
      const target: User = {
        ...mockUser,
        role: Role.ADMIN,
        id: 'admin-uuid',
        email: 'admin@test.com',
        companyId,
      };
      repo.findOne.mockResolvedValue(target);
      repo.save.mockResolvedValue({ ...target, role: Role.COMPANY_ADMIN });

      const result = await service.update(
        'admin-uuid',
        companyId,
        { role: Role.COMPANY_ADMIN } as any,
        Role.SUPER_ADMIN,
        'super-admin-uuid',
      );

      expect(result.role).toBe(Role.COMPANY_ADMIN);
    });
  });

  describe('WhatsApp teardown on removal', () => {
    const removalPaths: Array<[string, () => Promise<unknown>]> = [
      [
        'deactivateUser',
        () =>
          service.deactivateUser(
            'user-uuid-2',
            'requester-uuid',
            companyId,
            Role.COMPANY_ADMIN,
            removeDto,
          ),
      ],
    ];

    it.each(removalPaths)(
      '%s logs the removed user out of WhatsApp so the seat stops receiving',
      async (_name, run) => {
        primeRemovalLookups(proCompany);

        await run();

        expect(whatsappServiceMock.disconnect).toHaveBeenCalledWith(
          'user-uuid-2',
          companyId,
          'SEAT_REMOVED',
        );
      },
    );

    it.each(removalPaths)(
      '%s leaves the chats and messages on the departing agent, it is the company record',
      async (_name, run) => {
        primeRemovalLookups(proCompany);

        await run();

        // The real service exposes nothing that rewrites user_id on a whatsapp row.
        expect(
          Object.getOwnPropertyNames(UserReassignmentService.prototype).filter(
            (n) => /whatsapp/i.test(n),
          ),
        ).toEqual([]);
        expect(reassignmentServiceMock.reassignOwnedRecords).toHaveBeenCalled();
        expect(managerMock.query).not.toHaveBeenCalledWith(
          expect.stringContaining('whatsapp_'),
          expect.anything(),
        );
      },
    );

    it('reassigns the lead while the conversation stays put', async () => {
      primeRemovalLookups(proCompany);

      await service.deactivateUser(
        'user-uuid-2',
        'requester-uuid',
        companyId,
        Role.COMPANY_ADMIN,
        removeDto,
      );

      // The lead moves to the new agent through the ordinary owned-records pass.
      expect(reassignmentServiceMock.reassignOwnedRecords).toHaveBeenCalledWith(
        managerMock,
        companyId,
        'user-uuid-2',
        'user-uuid-3',
        'left',
        { collectIds: false },
      );
    });

    it('does not fail the removal when the disconnect fails', async () => {
      primeRemovalLookups(proCompany);
      whatsappServiceMock.disconnect.mockRejectedValue(
        new Error('socket gone'),
      );

      await expect(
        service.deactivateUser(
          'user-uuid-2',
          'requester-uuid',
          companyId,
          Role.COMPANY_ADMIN,
          removeDto,
        ),
      ).resolves.toBeDefined();
    });
  });

  describe('live socket disconnect on removal', () => {
    const removalPaths: Array<[string, () => Promise<unknown>, string]> = [
      [
        'deactivateUser',
        () => {
          primeRemovalLookups(proCompany);
          return service.deactivateUser(
            'user-uuid-2',
            'requester-uuid',
            companyId,
            Role.COMPANY_ADMIN,
            removeDto,
          );
        },
        'user-uuid-2',
      ],
      [
        'softDeleteUserWithReassignment',
        () => {
          primeRemovalLookups(proCompany);
          return service.softDeleteUserWithReassignment(
            'user-uuid-2',
            'requester-uuid',
            companyId,
            Role.COMPANY_ADMIN,
            removeDto,
          );
        },
        'user-uuid-2',
      ],
      [
        'trimToOneActiveUser',
        () => {
          repo.findOne.mockResolvedValueOnce({
            ...mockUser,
            id: 'keeper-uuid',
            role: Role.COMPANY_ADMIN,
          } as User);
          companyRepo.findOne.mockResolvedValue(freeCompany);
          repo.find.mockResolvedValue([{ ...mockUser, id: 'u-a' }] as User[]);
          repo.count.mockResolvedValue(1);
          reassignmentServiceMock.reassignOwnedRecords.mockResolvedValueOnce({
            ...emptyReport,
            fromUserId: 'u-a',
          });
          return service.trimToOneActiveUser(companyId, 'keeper-uuid', {
            keepUserId: 'keeper-uuid',
            reason: 'downgrade',
          });
        },
        'u-a',
      ],
    ];

    it.each(removalPaths)(
      '%s disconnects the removed user on both gateways after commit',
      async (_name, run, removedId) => {
        await run();

        expect(whatsappGatewayMock.disconnectUser).toHaveBeenCalledWith(
          removedId,
        );
        expect(notificationsGatewayMock.disconnectUser).toHaveBeenCalledWith(
          removedId,
        );
        const commits = transactionCommitted.mock.invocationCallOrder;
        expect(commits.length).toBeGreaterThan(0);
        const lastCommit = Math.max(...commits);
        for (const gateway of [whatsappGatewayMock, notificationsGatewayMock]) {
          expect(
            gateway.disconnectUser.mock.invocationCallOrder[0],
          ).toBeGreaterThan(lastCommit);
        }
      },
    );

    it.each(removalPaths)(
      '%s still succeeds when a socket disconnect throws',
      async (_name, run) => {
        whatsappGatewayMock.disconnectUser.mockImplementation(() => {
          throw new Error('adapter down');
        });
        notificationsGatewayMock.disconnectUser.mockImplementation(() => {
          throw new Error('adapter down');
        });

        await expect(run()).resolves.toBeDefined();
        expect(whatsappServiceMock.disconnect).toHaveBeenCalled();
      },
    );

    it('does not disconnect sockets when the removal fails', async () => {
      primeRemovalLookups(proCompany);
      reassignmentServiceMock.reassignOwnedRecords.mockRejectedValueOnce(
        new Error('db'),
      );

      await expect(
        service.deactivateUser(
          'user-uuid-2',
          'requester-uuid',
          companyId,
          Role.COMPANY_ADMIN,
          removeDto,
        ),
      ).rejects.toThrow('db');
      expect(whatsappGatewayMock.disconnectUser).not.toHaveBeenCalled();
      expect(notificationsGatewayMock.disconnectUser).not.toHaveBeenCalled();
    });
  });

  describe('deactivateUser', () => {
    it('decrements the seat (live-derived) and reassigns inside the locked transaction on paid plans', async () => {
      primeRemovalLookups(proCompany);
      const order: string[] = [];
      managerMock.query.mockImplementation(async () => {
        order.push('lock');
      });
      const compensate = jest.fn().mockResolvedValue(undefined);
      billingServiceMock.decrementSeat.mockImplementation(async () => {
        order.push('decrement');
        return { compensate };
      });
      managerMock.update.mockImplementation(async () => {
        order.push('write');
      });

      await service.deactivateUser(
        'user-uuid-2',
        'requester-uuid',
        companyId,
        Role.COMPANY_ADMIN,
        removeDto,
      );

      expect(billingServiceMock.decrementSeat).toHaveBeenCalledWith(proCompany);
      // Advisory lock is taken before the provider decrement, which is before the local write.
      expect(order).toEqual(['lock', 'decrement', 'write']);
      // FOR NO KEY UPDATE, so FK inserts pointing at the user are not blocked.
      expect(repo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({ lock: { mode: 'for_no_key_update' } }),
      );
      expect(managerMock.query).toHaveBeenCalledWith(
        'SELECT pg_advisory_xact_lock(hashtext($1))',
        [companyId],
      );
      expect(managerMock.update).toHaveBeenCalledWith(User, 'user-uuid-2', {
        isActive: false,
      });
      expect(compensate).not.toHaveBeenCalled();
      expect(reassignmentServiceMock.reassignOwnedRecords).toHaveBeenCalledWith(
        managerMock,
        companyId,
        'user-uuid-2',
        'user-uuid-3',
        'left',
        { collectIds: false },
      );
    });

    it('makes no provider call on FREE companies', async () => {
      primeRemovalLookups(freeCompany);
      await service.deactivateUser(
        'user-uuid-2',
        'requester-uuid',
        companyId,
        Role.COMPANY_ADMIN,
        removeDto,
      );
      // decrementSeat returns null for FREE (its default mock); no compensation path.
      expect(billingServiceMock.decrementSeat).toHaveBeenCalledWith(
        freeCompany,
      );
      expect(managerMock.update).toHaveBeenCalledWith(User, 'user-uuid-2', {
        isActive: false,
      });
    });

    it('skips the provider for a paid comp company with no subscription and still deactivates (Option B)', async () => {
      primeRemovalLookups(proCompanyNoSub);
      // decrementSeat is the single decision point for Option B; it returns null.
      billingServiceMock.decrementSeat.mockResolvedValue(null);
      await service.deactivateUser(
        'user-uuid-2',
        'requester-uuid',
        companyId,
        Role.COMPANY_ADMIN,
        removeDto,
      );
      expect(managerMock.update).toHaveBeenCalledWith(User, 'user-uuid-2', {
        isActive: false,
      });
    });

    it('compensates the seat when the local write fails and rethrows the original error', async () => {
      primeRemovalLookups(proCompany);
      const compensate = jest.fn().mockResolvedValue(undefined);
      billingServiceMock.decrementSeat.mockResolvedValue({ compensate });
      managerMock.update.mockRejectedValue(new Error('db down'));

      await expect(
        service.deactivateUser(
          'user-uuid-2',
          'requester-uuid',
          companyId,
          Role.COMPANY_ADMIN,
          removeDto,
        ),
      ).rejects.toThrow('db down');

      expect(compensate).toHaveBeenCalledTimes(1);
    });

    it('rejects self-removal', async () => {
      await expect(
        service.deactivateUser(
          'requester-uuid',
          'requester-uuid',
          companyId,
          Role.COMPANY_ADMIN,
          removeDto,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects when the reassignment target equals the removed user', async () => {
      await expect(
        service.deactivateUser(
          'user-uuid-2',
          'requester-uuid',
          companyId,
          Role.COMPANY_ADMIN,
          {
            reassignToUserId: 'user-uuid-2',
            reason: 'left',
          },
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects removing an equal-or-higher role for non super admins', async () => {
      // Locked target load returns a COMPANY_ADMIN (equal privilege to requester).
      repo.findOne.mockResolvedValueOnce({
        ...targetUser,
        role: Role.COMPANY_ADMIN,
      } as User);
      await expect(
        service.deactivateUser(
          'user-uuid-2',
          'requester-uuid',
          companyId,
          Role.COMPANY_ADMIN,
          removeDto,
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('rejects an inactive reassignment target', async () => {
      repo.findOne
        .mockResolvedValueOnce(targetUser as User) // locked target load
        .mockResolvedValueOnce(null); // locked reassignee load: inactive/missing
      await expect(
        service.deactivateUser(
          'user-uuid-2',
          'requester-uuid',
          companyId,
          Role.COMPANY_ADMIN,
          removeDto,
        ),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('softDeleteUserWithReassignment', () => {
    it('marks the row deleted and strips the login identity instead of removing it', async () => {
      primeRemovalLookups(proCompany);

      await service.softDeleteUserWithReassignment(
        'user-uuid-2',
        'requester-uuid',
        companyId,
        Role.COMPANY_ADMIN,
        removeDto,
      );

      expect(managerMock.delete).not.toHaveBeenCalled();
      const [, id, updates] = managerMock.update.mock.calls[0];
      expect(id).toBe('user-uuid-2');
      expect(updates).toMatchObject({
        isActive: false,
        googleId: null,
        password: null,
      });
      expect(updates.deletedAt).toBeInstanceOf(Date);
    });

    it('reassigns owned records within the soft-delete transaction', async () => {
      primeRemovalLookups(proCompany);

      await service.softDeleteUserWithReassignment(
        'user-uuid-2',
        'requester-uuid',
        companyId,
        Role.COMPANY_ADMIN,
        removeDto,
      );

      expect(reassignmentServiceMock.reassignOwnedRecords).toHaveBeenCalledWith(
        managerMock,
        companyId,
        'user-uuid-2',
        'user-uuid-3',
        'left',
        { collectIds: false },
      );
    });

    it('does not decrement the seat when deleting an already deactivated user', async () => {
      primeRemovalLookups(proCompany, { ...targetUser, isActive: false });

      await service.softDeleteUserWithReassignment(
        'user-uuid-2',
        'requester-uuid',
        companyId,
        Role.COMPANY_ADMIN,
        removeDto,
      );

      expect(billingServiceMock.decrementSeat).not.toHaveBeenCalled();
    });

    it('logs the deleted user out of WhatsApp so the seat stops receiving', async () => {
      primeRemovalLookups(proCompany);

      await service.softDeleteUserWithReassignment(
        'user-uuid-2',
        'requester-uuid',
        companyId,
        Role.COMPANY_ADMIN,
        removeDto,
      );

      expect(whatsappServiceMock.disconnect).toHaveBeenCalledWith(
        'user-uuid-2',
        companyId,
        'SEAT_REMOVED',
      );
    });
  });

  describe('trimToOneActiveUser', () => {
    const keeper = {
      ...mockUser,
      id: 'keeper-uuid',
      role: Role.COMPANY_ADMIN,
      isActive: true,
    };
    const trimDto = {
      keepUserId: 'keeper-uuid',
      reason: 'Downgrading to the Free plan',
    };

    it('sets the seat quantity to 1 for PRO (the keeper seat), then deactivates and reassigns every other active user', async () => {
      repo.findOne.mockResolvedValueOnce(keeper as User);
      companyRepo.findOne.mockResolvedValue(proCompany as Company);
      repo.find.mockResolvedValue([
        { ...mockUser, id: 'u-a' },
        { ...mockUser, id: 'u-b' },
      ] as User[]);
      billingServiceMock.getLiveSeatQuantity.mockResolvedValue(5);
      repo.count.mockResolvedValue(1); // backstop: exactly one active remains

      const result = await service.trimToOneActiveUser(
        companyId,
        'keeper-uuid',
        trimDto,
      );

      expect(managerMock.query).toHaveBeenCalledWith(
        'SELECT pg_advisory_xact_lock(hashtext($1))',
        [companyId],
      );
      expect(billingServiceMock.getLiveSeatQuantity).toHaveBeenCalledWith(
        proCompany,
      );
      expect(billingServiceMock.setSeatQuantity).toHaveBeenCalledWith(
        proCompany,
        1,
      );
      expect(managerMock.update).toHaveBeenCalledWith(User, 'u-a', {
        isActive: false,
      });
      expect(managerMock.update).toHaveBeenCalledWith(User, 'u-b', {
        isActive: false,
      });
      expect(
        reassignmentServiceMock.reassignOwnedRecords,
      ).toHaveBeenCalledTimes(2);
      expect(result.deactivatedCount).toBe(2);
      expect(result.reports).toHaveLength(2);
    });

    it('aborts (409) when more than one active user remains at the end of the trim', async () => {
      repo.findOne.mockResolvedValueOnce(keeper as User);
      companyRepo.findOne.mockResolvedValue(proCompany as Company);
      repo.find.mockResolvedValue([{ ...mockUser, id: 'u-a' }] as User[]);
      billingServiceMock.getLiveSeatQuantity.mockResolvedValue(5);
      repo.count.mockResolvedValue(2); // a concurrent add slipped in

      await expect(
        service.trimToOneActiveUser(companyId, 'keeper-uuid', trimDto),
      ).rejects.toThrow(ConflictException);
      // Seat was moved to 1, so the abort must compensate back to the captured baseline.
      expect(billingServiceMock.setSeatQuantity).toHaveBeenNthCalledWith(
        1,
        proCompany,
        1,
      );
      expect(billingServiceMock.setSeatQuantity).toHaveBeenNthCalledWith(
        2,
        proCompany,
        5,
      );
    });

    it('skips the provider call when the company has no subscription', async () => {
      repo.findOne.mockResolvedValueOnce(keeper as User);
      companyRepo.findOne.mockResolvedValue(proCompanyNoSub as Company);
      repo.find.mockResolvedValue([{ ...mockUser, id: 'u-a' }] as User[]);
      repo.count.mockResolvedValue(1);

      const result = await service.trimToOneActiveUser(
        companyId,
        'keeper-uuid',
        trimDto,
      );
      expect(billingServiceMock.getLiveSeatQuantity).not.toHaveBeenCalled();
      expect(billingServiceMock.setSeatQuantity).not.toHaveBeenCalled();
      expect(result.deactivatedCount).toBe(1);
    });

    it('rejects a keeper who is not a company admin', async () => {
      repo.findOne.mockResolvedValueOnce({
        ...keeper,
        role: Role.AGENT,
      } as User);
      await expect(
        service.trimToOneActiveUser(companyId, 'keeper-uuid', trimDto),
      ).rejects.toThrow(BadRequestException);
    });

    it('is a no-op when only the keeper is active', async () => {
      repo.findOne.mockResolvedValueOnce(keeper as User);
      companyRepo.findOne.mockResolvedValue(proCompany as Company);
      repo.find.mockResolvedValue([]);
      const result = await service.trimToOneActiveUser(
        companyId,
        'keeper-uuid',
        trimDto,
      );
      expect(result).toEqual({ deactivatedCount: 0, reports: [] });
      expect(billingServiceMock.setSeatQuantity).not.toHaveBeenCalled();
    });

    it('compensates the seat quantity when the bulk transaction fails', async () => {
      repo.findOne.mockResolvedValueOnce(keeper as User);
      companyRepo.findOne.mockResolvedValue(proCompany as Company);
      repo.find.mockResolvedValue([{ ...mockUser, id: 'u-a' }] as User[]);
      billingServiceMock.getLiveSeatQuantity.mockResolvedValue(5);
      managerMock.update.mockRejectedValue(new Error('db down'));

      await expect(
        service.trimToOneActiveUser(companyId, 'keeper-uuid', trimDto),
      ).rejects.toThrow('db down');
      expect(billingServiceMock.setSeatQuantity).toHaveBeenNthCalledWith(
        1,
        proCompany,
        1,
      );
      expect(billingServiceMock.setSeatQuantity).toHaveBeenNthCalledWith(
        2,
        proCompany,
        5,
      );
    });
  });

  describe('reactivateUser', () => {
    const inactiveTarget = { ...targetUser, isActive: false };

    it('increments the seat (live baseline + 1) before activating on paid plans', async () => {
      repo.findOne
        .mockResolvedValueOnce(inactiveTarget as User) // locked target load
        .mockResolvedValueOnce(targetUser as User); // refreshed row after activation
      companyRepo.findOne.mockResolvedValue(proCompany as Company);
      billingServiceMock.getLiveSeatQuantity.mockResolvedValue(5);

      await service.reactivateUser(
        'user-uuid-2',
        companyId,
        Role.COMPANY_ADMIN,
        'requester-uuid',
      );

      expect(managerMock.query).toHaveBeenCalledWith(
        'SELECT pg_advisory_xact_lock(hashtext($1))',
        [companyId],
      );
      expect(billingServiceMock.getLiveSeatQuantity).toHaveBeenCalledWith(
        proCompany,
      );
      expect(billingServiceMock.setSeatQuantity).toHaveBeenCalledWith(
        proCompany,
        6,
      );
      expect(managerMock.update).toHaveBeenCalledWith(User, 'user-uuid-2', {
        isActive: true,
      });
    });

    it('skips the provider for a paid comp company with no subscription and still reactivates (Option B)', async () => {
      repo.findOne
        .mockResolvedValueOnce(inactiveTarget as User) // locked target load
        .mockResolvedValueOnce(targetUser as User); // refreshed row
      companyRepo.findOne.mockResolvedValue(proCompanyNoSub as Company);

      await service.reactivateUser(
        'user-uuid-2',
        companyId,
        Role.COMPANY_ADMIN,
        'requester-uuid',
      );

      expect(billingServiceMock.getLiveSeatQuantity).not.toHaveBeenCalled();
      expect(billingServiceMock.setSeatQuantity).not.toHaveBeenCalled();
      expect(managerMock.update).toHaveBeenCalledWith(User, 'user-uuid-2', {
        isActive: true,
      });
    });

    it('enforces the FREE active-user cap (counted inside the lock)', async () => {
      repo.findOne.mockResolvedValueOnce(inactiveTarget as User); // locked target load
      companyRepo.findOne.mockResolvedValue(freeCompany as Company);
      repo.count.mockResolvedValue(1);
      await expect(
        service.reactivateUser(
          'user-uuid-2',
          companyId,
          Role.COMPANY_ADMIN,
          'requester-uuid',
        ),
      ).rejects.toThrow(BadRequestException);
      expect(billingServiceMock.setSeatQuantity).not.toHaveBeenCalled();
    });

    it('rejects reactivating an already active user', async () => {
      repo.findOne.mockResolvedValueOnce(targetUser as User); // locked load: already active
      await expect(
        service.reactivateUser(
          'user-uuid-2',
          companyId,
          Role.COMPANY_ADMIN,
          'requester-uuid',
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('record history', () => {
    it('records DEACTIVATE for each user trimmed, inside the trim transaction', async () => {
      const keeper = {
        ...mockUser,
        id: 'keeper-uuid',
        role: Role.COMPANY_ADMIN,
        isActive: true,
      };
      repo.findOne.mockResolvedValueOnce(keeper as User);
      companyRepo.findOne.mockResolvedValue(proCompanyNoSub as Company);
      repo.find.mockResolvedValue([
        { ...mockUser, id: 'u-a', name: 'Agent A' },
        { ...mockUser, id: 'u-b', name: 'Agent B' },
      ] as User[]);
      repo.count.mockResolvedValue(1);

      await service.trimToOneActiveUser(companyId, 'keeper-uuid', {
        keepUserId: 'keeper-uuid',
        reason: 'Downgrading to the Free plan',
      });

      expect(recordHistoryMock.record).toHaveBeenCalledTimes(2);
      for (const [id, name] of [
        ['u-a', 'Agent A'],
        ['u-b', 'Agent B'],
      ]) {
        expect(recordHistoryMock.record).toHaveBeenCalledWith(managerMock, {
          companyId,
          action: RecordHistoryAction.DEACTIVATE,
          entityType: 'User',
          entityId: id,
          entityTitle: name,
          reason: 'Downgrading to the Free plan',
          actorId: 'keeper-uuid',
          actorName: 'Requester Name',
          regionCode: null,
          metadata: { reassignToUserId: 'keeper-uuid' },
        });
      }
      expect(recordHistoryMock.resolveActorName).toHaveBeenCalledTimes(1);
    });

    it('records DEACTIVATE inside the removal transaction', async () => {
      primeRemovalLookups(proCompany);

      await service.deactivateUser(
        'user-uuid-2',
        'requester-uuid',
        companyId,
        Role.COMPANY_ADMIN,
        removeDto,
      );

      expect(recordHistoryMock.record).toHaveBeenCalledWith(managerMock, {
        companyId,
        action: RecordHistoryAction.DEACTIVATE,
        entityType: 'User',
        entityId: 'user-uuid-2',
        entityTitle: 'Test Agent',
        reason: 'left',
        actorId: 'requester-uuid',
        actorName: 'Requester Name',
        regionCode: null,
        metadata: { reassignToUserId: 'user-uuid-3' },
      });
      expect(recordHistoryMock.resolveActorName).toHaveBeenCalledWith(
        managerMock,
        'requester-uuid',
      );
    });

    it('compensates the seat and rethrows when the history write fails', async () => {
      primeRemovalLookups(proCompany);
      const compensate = jest.fn().mockResolvedValue(undefined);
      billingServiceMock.decrementSeat.mockResolvedValue({ compensate });
      recordHistoryMock.record.mockRejectedValue(new Error('history down'));

      await expect(
        service.deactivateUser(
          'user-uuid-2',
          'requester-uuid',
          companyId,
          Role.COMPANY_ADMIN,
          removeDto,
        ),
      ).rejects.toThrow('history down');

      expect(compensate).toHaveBeenCalledTimes(1);
      expect(whatsappServiceMock.disconnect).not.toHaveBeenCalled();
    });

    it('records DELETE with the email when the name is blank', async () => {
      primeRemovalLookups(proCompany, { ...targetUser, name: '  ' });

      await service.softDeleteUserWithReassignment(
        'user-uuid-2',
        'requester-uuid',
        companyId,
        Role.COMPANY_ADMIN,
        removeDto,
      );

      expect(recordHistoryMock.record).toHaveBeenCalledWith(
        managerMock,
        expect.objectContaining({
          action: RecordHistoryAction.DELETE,
          entityId: 'user-uuid-2',
          entityTitle: 'agent@test.com',
          reason: 'left',
          actorId: 'requester-uuid',
        }),
      );
    });

    it('records REACTIVATE with the optional reason', async () => {
      repo.findOne
        .mockResolvedValueOnce({ ...targetUser, isActive: false } as User)
        .mockResolvedValueOnce(targetUser as User);
      companyRepo.findOne.mockResolvedValue(proCompanyNoSub as Company);

      await service.reactivateUser(
        'user-uuid-2',
        companyId,
        Role.COMPANY_ADMIN,
        'requester-uuid',
        'Rejoined',
      );

      expect(recordHistoryMock.record).toHaveBeenCalledWith(
        managerMock,
        expect.objectContaining({
          companyId,
          action: RecordHistoryAction.REACTIVATE,
          entityId: 'user-uuid-2',
          reason: 'Rejoined',
          actorId: 'requester-uuid',
          actorName: 'Requester Name',
        }),
      );
    });

    it('records REACTIVATE with a null reason when none is given', async () => {
      repo.findOne
        .mockResolvedValueOnce({ ...targetUser, isActive: false } as User)
        .mockResolvedValueOnce(targetUser as User);
      companyRepo.findOne.mockResolvedValue(proCompanyNoSub as Company);

      await service.reactivateUser(
        'user-uuid-2',
        companyId,
        Role.COMPANY_ADMIN,
        'requester-uuid',
      );

      expect(recordHistoryMock.record).toHaveBeenCalledWith(
        managerMock,
        expect.objectContaining({
          action: RecordHistoryAction.REACTIVATE,
          reason: null,
        }),
      );
    });

    it('writes no history when reactivation is refused', async () => {
      repo.findOne.mockResolvedValueOnce({
        ...targetUser,
        isActive: false,
      } as User);
      companyRepo.findOne.mockResolvedValue(freeCompany as Company);
      repo.count.mockResolvedValue(1);

      await expect(
        service.reactivateUser(
          'user-uuid-2',
          companyId,
          Role.COMPANY_ADMIN,
          'requester-uuid',
        ),
      ).rejects.toThrow(BadRequestException);
      expect(recordHistoryMock.record).not.toHaveBeenCalled();
    });
  });

  describe('findActiveMembers', () => {
    it('queries active non-super-admin members scoped to the company, capped at 500', async () => {
      repo.find.mockResolvedValue([{ id: 'u1' }] as User[]);

      const result = await service.findActiveMembers(companyId);

      expect(repo.find).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ companyId, isActive: true }),
          take: 500,
        }),
      );
      expect(result).toEqual([{ id: 'u1' }]);
    });
  });

  describe('create - user limit enforcement', () => {
    it('should throw BadRequestException when company user limit is reached', async () => {
      const mockCompany = {
        id: companyId,
        subscriptionTier: 'FREE',
        maxUsers: 1,
      } as any;
      companyRepo.findOne.mockResolvedValue(mockCompany);
      repo.count.mockResolvedValue(1); // already at limit
      repo.findOne.mockResolvedValue(null); // email not taken

      await expect(
        service.create(
          {
            email: 'new@test.com',
            password: 'pass',
            name: 'New',
            role: Role.AGENT,
          },
          companyId,
          Role.COMPANY_ADMIN,
        ),
      ).rejects.toThrow('Your FREE plan allows up to 1 user');
    });

    it('should allow creation when under user limit', async () => {
      const mockCompany = {
        id: companyId,
        subscriptionTier: 'PRO',
        maxUsers: 999,
      } as any;
      companyRepo.findOne.mockResolvedValue(mockCompany);
      repo.count.mockResolvedValue(3);
      repo.findOne.mockResolvedValue(null);
      (bcrypt.hash as jest.Mock).mockResolvedValue('hashed');
      repo.create.mockReturnValue(mockUser);
      repo.save.mockResolvedValue(mockUser);

      const result = await service.create(
        {
          email: 'new@test.com',
          password: 'pass',
          name: 'New',
          role: Role.AGENT,
        },
        companyId,
        Role.COMPANY_ADMIN,
      );
      expect(result).toEqual(withoutCredentials(mockUser));
    });

    it('should throw NotFoundException when company is not found', async () => {
      companyRepo.findOne.mockResolvedValue(null);

      await expect(
        service.create(
          {
            email: 'new@test.com',
            password: 'pass',
            name: 'New',
            role: Role.AGENT,
          },
          companyId,
          Role.COMPANY_ADMIN,
        ),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('inviteUser', () => {
    beforeEach(() => {
      const mockRandomBytes = {
        toString: jest.fn().mockReturnValue('abc123temppassword'),
      };
      (crypto.randomBytes as jest.Mock).mockReturnValue(mockRandomBytes);

      // Default: company exists with room to spare
      companyRepo.findOne.mockResolvedValue({
        id: companyId,
        subscriptionTier: 'PRO',
        maxUsers: 999,
      } as any);
      repo.count.mockResolvedValue(2);
    });

    it('creates a user with temporary password and mustChangePassword=true', async () => {
      repo.findOne.mockResolvedValue(null);
      const invitedUser = {
        ...mockUser,
        name: 'Jane Smith',
        email: 'jane@company.com',
        mustChangePassword: true,
      };
      repo.create.mockReturnValue(invitedUser as User);
      repo.save.mockResolvedValue(invitedUser as User);

      const dto = {
        email: 'jane@company.com',
        firstName: 'Jane',
        lastName: 'Smith',
        role: Role.AGENT,
      };
      const result = await service.inviteUser(
        companyId,
        dto,
        Role.COMPANY_ADMIN,
      );

      expect(crypto.randomBytes).toHaveBeenCalledWith(32);
      expect(bcrypt.hash).toHaveBeenCalledWith('abc123temppassword', 12);
      expect(repo.create).toHaveBeenCalledWith({
        name: 'Jane Smith',
        email: 'jane@company.com',
        password: 'hashed-password',
        role: Role.AGENT,
        companyId,
        mustChangePassword: true,
        regionCodes: [],
      });
      expect(result.mustChangePassword).toBe(true);
    });

    it('throws ConflictException when email already exists', async () => {
      repo.findOne.mockResolvedValue(mockUser);

      const dto = {
        email: 'agent@test.com',
        firstName: 'Duplicate',
        lastName: 'User',
      };
      await expect(
        service.inviteUser(companyId, dto, Role.COMPANY_ADMIN),
      ).rejects.toThrow(ConflictException);
    });

    it('throws BadRequestException when company user limit is reached', async () => {
      const mockCompany = {
        id: companyId,
        subscriptionTier: 'FREE',
        maxUsers: 1,
      } as any;
      companyRepo.findOne.mockResolvedValue(mockCompany);
      repo.count.mockResolvedValue(1);

      const dto = {
        email: 'new@test.com',
        firstName: 'New',
        lastName: 'User',
        role: Role.AGENT,
      };
      await expect(
        service.inviteUser(companyId, dto, Role.COMPANY_ADMIN),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws BadRequestException with correct message when limit is reached', async () => {
      const mockCompany = {
        id: companyId,
        subscriptionTier: 'FREE',
        maxUsers: 1,
      } as any;
      companyRepo.findOne.mockResolvedValue(mockCompany);
      repo.count.mockResolvedValue(1);

      const dto = {
        email: 'new@test.com',
        firstName: 'New',
        lastName: 'User',
        role: Role.AGENT,
      };
      await expect(
        service.inviteUser(companyId, dto, Role.COMPANY_ADMIN),
      ).rejects.toThrow('Your FREE plan allows up to 1 user');
    });

    it('throws NotFoundException when company is not found during invite', async () => {
      companyRepo.findOne.mockResolvedValue(null);

      const dto = {
        email: 'new@test.com',
        firstName: 'New',
        lastName: 'User',
        role: Role.AGENT,
      };
      await expect(
        service.inviteUser(companyId, dto, Role.COMPANY_ADMIN),
      ).rejects.toThrow(NotFoundException);
    });

    it('combines firstName and lastName into name', async () => {
      repo.findOne.mockResolvedValue(null);
      const invitedUser = {
        ...mockUser,
        name: 'Ahmed Al-Rashid',
        mustChangePassword: true,
      };
      repo.create.mockReturnValue(invitedUser as User);
      repo.save.mockResolvedValue(invitedUser as User);

      const dto = {
        email: 'ahmed@company.com',
        firstName: 'Ahmed',
        lastName: 'Al-Rashid',
      };
      await service.inviteUser(companyId, dto, Role.COMPANY_ADMIN);

      expect(repo.create).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Ahmed Al-Rashid' }),
      );
    });

    it('sends the invite via the system-branded email with the company name', async () => {
      repo.findOne.mockResolvedValue(null);
      const invitedUser = {
        ...mockUser,
        name: 'Jane Smith',
        email: 'jane@company.com',
        mustChangePassword: true,
      };
      repo.create.mockReturnValue(invitedUser as User);
      repo.save.mockResolvedValue(invitedUser as User);
      (companyRepo.findOne as jest.Mock).mockResolvedValue({
        id: companyId,
        name: 'Acme Realty',
      });

      const mockRandomBytes = {
        toString: jest.fn().mockReturnValue('abc123temppassword'),
      };
      (crypto.randomBytes as jest.Mock).mockReturnValue(mockRandomBytes);

      await service.inviteUser(
        companyId,
        {
          email: 'jane@company.com',
          firstName: 'Jane',
          lastName: 'Smith',
          role: Role.AGENT,
        },
        Role.COMPANY_ADMIN,
      );

      // Wait for fire-and-forget to complete
      await new Promise((resolve) => setImmediate(resolve));

      expect(systemEmail.sendInvite).toHaveBeenCalledWith(
        { email: 'jane@company.com', name: 'Jane Smith' },
        Role.AGENT,
        'Acme Realty',
        expect.stringContaining('/accept-invite?token='),
      );
    });

    it('still returns saved user even when the invite email throws', async () => {
      repo.findOne.mockResolvedValue(null);
      const invitedUser = {
        ...mockUser,
        name: 'Jane Smith',
        email: 'jane@company.com',
        mustChangePassword: true,
      };
      repo.create.mockReturnValue(invitedUser as User);
      repo.save.mockResolvedValue(invitedUser as User);
      (systemEmail.sendInvite as jest.Mock).mockRejectedValue(
        new Error('transport error'),
      );

      const mockRandomBytes = {
        toString: jest.fn().mockReturnValue('abc123temppassword'),
      };
      (crypto.randomBytes as jest.Mock).mockReturnValue(mockRandomBytes);

      const result = await service.inviteUser(
        companyId,
        {
          email: 'jane@company.com',
          firstName: 'Jane',
          lastName: 'Smith',
          role: Role.AGENT,
        },
        Role.COMPANY_ADMIN,
      );

      expect(result).toBeDefined();
      expect(result.email).toBe('jane@company.com');
    });

    it('reserves a seat before saving the invited user', async () => {
      repo.findOne.mockResolvedValue(null);
      const invitedUser = {
        ...mockUser,
        name: 'Jane Smith',
        email: 'jane@company.com',
        mustChangePassword: true,
      };
      repo.create.mockReturnValue(invitedUser as User);
      repo.save.mockResolvedValue(invitedUser as User);
      const release = jest.fn().mockResolvedValue(undefined);
      billingService.reserveSeat.mockResolvedValue({
        subscriptionId: 'sub_test_1',
        targetQuantity: 3,
        release,
      });

      const dto = {
        email: 'jane@company.com',
        firstName: 'Jane',
        lastName: 'Smith',
        role: Role.AGENT,
      };
      const result = await service.inviteUser(
        companyId,
        dto,
        Role.COMPANY_ADMIN,
      );

      expect(
        billingService.reserveSeat.mock.invocationCallOrder[0],
      ).toBeLessThan(repo.save.mock.invocationCallOrder[0]);
      expect(release).not.toHaveBeenCalled();
      expect(result.mustChangePassword).toBe(true);
    });

    it('creates no invite when the provider rejects the seat change', async () => {
      repo.findOne.mockResolvedValue(null);
      billingService.reserveSeat.mockRejectedValue(
        new HttpException(
          {
            message: 'Payment required',
            error: 'Payment Required',
            statusCode: HttpStatus.PAYMENT_REQUIRED,
          },
          HttpStatus.PAYMENT_REQUIRED,
        ),
      );

      const dto = {
        email: 'jane@company.com',
        firstName: 'Jane',
        lastName: 'Smith',
        role: Role.AGENT,
      };
      const err = await service
        .inviteUser(companyId, dto, Role.COMPANY_ADMIN)
        .catch((e) => e);

      expect(err).toBeInstanceOf(HttpException);
      expect(err.getStatus()).toBe(HttpStatus.PAYMENT_REQUIRED);
      expect(repo.save).not.toHaveBeenCalled();
      expect(systemEmail.sendInvite).not.toHaveBeenCalled();
    });

    it('releases the seat when the invited user save fails', async () => {
      repo.findOne.mockResolvedValue(null);
      repo.create.mockReturnValue(mockUser);
      repo.save.mockRejectedValue(new Error('insert failed'));
      const release = jest.fn().mockResolvedValue(undefined);
      billingService.reserveSeat.mockResolvedValue({
        subscriptionId: 'sub_test_1',
        targetQuantity: 3,
        release,
      });

      const dto = {
        email: 'jane@company.com',
        firstName: 'Jane',
        lastName: 'Smith',
        role: Role.AGENT,
      };
      await expect(
        service.inviteUser(companyId, dto, Role.COMPANY_ADMIN),
      ).rejects.toThrow('insert failed');
      expect(release).toHaveBeenCalledTimes(1);
    });
  });

  describe('create - seat gate (paid plans)', () => {
    const paidCompany = {
      id: companyId,
      subscriptionTier: 'PRO',
      maxUsers: 999,
      purchasedSeats: 3,
      billingSubscriptionId: 'sub_test_123',
    } as any;
    const dto = {
      name: 'Paid Agent',
      email: 'paid@test.com',
      password: 'pass123',
      role: Role.AGENT,
    };

    beforeEach(() => {
      companyRepo.findOne.mockResolvedValue(paidCompany);
      repo.findOne.mockResolvedValue(null);
      repo.create.mockReturnValue(mockUser);
      repo.save.mockResolvedValue(mockUser);
    });

    it('reserves a seat with the provider before saving the user', async () => {
      const release = jest.fn().mockResolvedValue(undefined);
      billingService.reserveSeat.mockResolvedValue({
        subscriptionId: 'sub_test_123',
        targetQuantity: 4,
        release,
      });

      const result = await service.create(
        dto as any,
        companyId,
        Role.COMPANY_ADMIN,
      );

      expect(billingService.reserveSeat).toHaveBeenCalledWith(paidCompany);
      expect(
        billingService.reserveSeat.mock.invocationCallOrder[0],
      ).toBeLessThan(repo.save.mock.invocationCallOrder[0]);
      expect(release).not.toHaveBeenCalled();
      expect(result).toEqual(withoutCredentials(mockUser));
    });

    it('creates no user when the provider rejects the seat change', async () => {
      billingService.reserveSeat.mockRejectedValue(
        new HttpException(
          {
            message:
              'The billing provider rejected the seat change. No user was created.',
            error: 'Payment Required',
            statusCode: HttpStatus.PAYMENT_REQUIRED,
          },
          HttpStatus.PAYMENT_REQUIRED,
        ),
      );

      const err = await service
        .create(dto as any, companyId, Role.COMPANY_ADMIN)
        .catch((e) => e);

      expect(err).toBeInstanceOf(HttpException);
      expect(err.getStatus()).toBe(HttpStatus.PAYMENT_REQUIRED);
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('releases the reserved seat when the local insert fails, then rethrows the original error', async () => {
      const release = jest.fn().mockResolvedValue(undefined);
      billingService.reserveSeat.mockResolvedValue({
        subscriptionId: 'sub_test_123',
        targetQuantity: 4,
        release,
      });
      repo.save.mockRejectedValue(
        new Error('duplicate key value violates unique constraint'),
      );

      await expect(
        service.create(dto as any, companyId, Role.COMPANY_ADMIN),
      ).rejects.toThrow('duplicate key');
      expect(release).toHaveBeenCalledTimes(1);
    });

    it('never writes purchasedSeats locally (webhook is the single writer)', async () => {
      billingService.reserveSeat.mockResolvedValue({
        subscriptionId: 'sub_test_123',
        targetQuantity: 4,
        release: jest.fn().mockResolvedValue(undefined),
      });

      await service.create(dto as any, companyId, Role.COMPANY_ADMIN);

      expect(companyRepo.update).not.toHaveBeenCalled();
    });

    it('creates a FREE user under the cap; reserveSeat no-ops via null', async () => {
      const freeCompany = {
        id: companyId,
        subscriptionTier: 'FREE',
        maxUsers: 1,
      } as any;
      companyRepo.findOne.mockResolvedValue(freeCompany);
      repo.count.mockResolvedValue(0);
      billingService.reserveSeat.mockResolvedValue(null);

      const result = await service.create(
        dto as any,
        companyId,
        Role.COMPANY_ADMIN,
      );

      expect(billingService.reserveSeat).toHaveBeenCalledWith(freeCompany);
      expect(result).toEqual(withoutCredentials(mockUser));
    });
  });
  // Region assignment is a permission boundary, so every branch is pinned here.
  describe('region assignment', () => {
    const activeRegions = ['makkah', 'punjab'];

    // Every region read goes through this column, and a rename would fail
    // silently at runtime rather than at compile time.
    it('stores regions in the jsonb column the migration creates', () => {
      const column = getMetadataArgsStorage()
        .filterColumns(User)
        .find((c) => c.propertyName === 'regionCodes');

      expect(column?.options.name).toBe('region_codes');
      expect(column?.options.type).toBe('jsonb');
    });

    describe('setRegions', () => {
      it('replaces the whole set, not merges into it', async () => {
        repo.findOne.mockResolvedValue(mockUser);
        companyRepo.findOne.mockResolvedValue({ activeRegions } as any);

        const result = await service.setRegions(mockUser.id, companyId, [
          'punjab',
        ]);

        expect(repo.update).toHaveBeenCalledWith(mockUser.id, {
          regionCodes: ['punjab'],
        });
        expect(result).toEqual({ id: mockUser.id, regionCodes: ['punjab'] });
      });

      it('rejects a code the company does not operate', async () => {
        repo.findOne.mockResolvedValue(mockUser);
        companyRepo.findOne.mockResolvedValue({ activeRegions } as any);

        await expect(
          service.setRegions(mockUser.id, companyId, ['makkah', 'dubai']),
        ).rejects.toThrow(BadRequestException);
        expect(repo.update).not.toHaveBeenCalled();
      });

      it('de-duplicates a repeated code', async () => {
        repo.findOne.mockResolvedValue(mockUser);
        companyRepo.findOne.mockResolvedValue({ activeRegions } as any);

        const result = await service.setRegions(mockUser.id, companyId, [
          'makkah',
          'makkah',
        ]);

        expect(result.regionCodes).toEqual(['makkah']);
      });

      it('clears every assignment on an empty array', async () => {
        repo.findOne.mockResolvedValue(mockUser);
        companyRepo.findOne.mockResolvedValue({ activeRegions } as any);

        const result = await service.setRegions(mockUser.id, companyId, []);

        expect(repo.update).toHaveBeenCalledWith(mockUser.id, {
          regionCodes: [],
        });
        expect(result.regionCodes).toEqual([]);
      });

      // SUPER_ADMIN can reach this for a user with no company.
      it('rejects a user with no company instead of querying for one', async () => {
        repo.findOne.mockResolvedValue({ ...mockUser, companyId: null });

        await expect(
          service.setRegions(mockUser.id, undefined, ['punjab']),
        ).rejects.toThrow(BadRequestException);

        expect(companyRepo.findOne).not.toHaveBeenCalled();
        expect(repo.update).not.toHaveBeenCalled();
      });
    });

    describe('create seeding', () => {
      const dto = {
        name: 'Seeded Agent',
        email: 'seeded@test.com',
        password: 'pass123',
        role: Role.AGENT,
      } as any;

      function arrangeCompany(company: Record<string, unknown>) {
        companyRepo.findOne.mockResolvedValue(company as any);
        repo.count.mockResolvedValue(0);
        repo.findOne.mockResolvedValue(null);
        repo.create.mockReturnValue(mockUser);
        repo.save.mockResolvedValue(mockUser);
        billingService.reserveSeat.mockResolvedValue(null as any);
      }

      it('uses the codes given', async () => {
        arrangeCompany({
          id: companyId,
          subscriptionTier: 'FREE',
          maxUsers: 5,
          defaultRegionCode: 'makkah',
          activeRegions,
        });

        await service.create(
          { ...dto, regionCodes: ['punjab'] },
          companyId,
          Role.COMPANY_ADMIN,
        );

        expect(repo.create).toHaveBeenCalledWith(
          expect.objectContaining({ regionCodes: ['punjab'] }),
        );
      });

      it('falls back to the company default when none are given', async () => {
        arrangeCompany({
          id: companyId,
          subscriptionTier: 'FREE',
          maxUsers: 5,
          defaultRegionCode: 'makkah',
          activeRegions,
        });

        await service.create(dto, companyId, Role.COMPANY_ADMIN);

        expect(repo.create).toHaveBeenCalledWith(
          expect.objectContaining({ regionCodes: ['makkah'] }),
        );
      });

      // Without this the member is created with zero assignments, which is the
      // exact state the region interceptor cannot scope.
      it('falls back to an active region when the company has no default', async () => {
        arrangeCompany({
          id: companyId,
          subscriptionTier: 'FREE',
          maxUsers: 5,
          defaultRegionCode: null,
          activeRegions,
        });

        await service.create(dto, companyId, Role.COMPANY_ADMIN);

        expect(repo.create).toHaveBeenCalledWith(
          expect.objectContaining({ regionCodes: ['makkah'] }),
        );
      });

      it('rejects a create code outside the company regions', async () => {
        arrangeCompany({
          id: companyId,
          subscriptionTier: 'FREE',
          maxUsers: 5,
          defaultRegionCode: 'makkah',
          activeRegions,
        });

        await expect(
          service.create(
            { ...dto, regionCodes: ['dubai'] },
            companyId,
            Role.COMPANY_ADMIN,
          ),
        ).rejects.toThrow(BadRequestException);
      });
    });
  });

  describe('updatePassword', () => {
    it('stores the new hash and change time, then ends every session of the user', async () => {
      await service.updatePassword('user-uuid-1', 'new-hash');

      expect(repo.update).toHaveBeenCalledWith('user-uuid-1', {
        password: 'new-hash',
        passwordChangedAt: expect.any(Date),
      });
      expect(refreshTokenRepoMock.delete).toHaveBeenCalledWith({
        userId: 'user-uuid-1',
      });
      expect(whatsappGatewayMock.disconnectUser).toHaveBeenCalledWith(
        'user-uuid-1',
      );
      expect(notificationsGatewayMock.disconnectUser).toHaveBeenCalledWith(
        'user-uuid-1',
      );
    });
  });
});
