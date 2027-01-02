import {
  Injectable,
  BadRequestException,
  Logger,
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { UsersService } from '../users/users.service';
import {
  CompaniesService,
  generateCompanySlug,
} from '../companies/companies.service';
import { User } from '../users/entities/user.entity';
import { Region, resolveRegions } from '@shared/constants/regions';
import { seesAllRegions } from '@shared/utils/region-visibility.util';
import { isWhatsappConfigured } from '@shared/utils/whatsapp-config.util';
import { envString } from '@shared/utils/env.util';
import { RegisterDto } from './dto/register.dto';
import { Role } from '@shared/enums/roles.enum';
import { SubscriptionTier } from '../companies/entities/company.entity';
import {
  CompanyLockState,
  LockStateService,
} from '@modules/lock/lock-state.service';
import { SystemEmailService } from '@modules/email/system-email.service';
import { errorMessage } from '@shared/utils/error.util';
import { DataSource, EntityManager, LessThan, Repository } from 'typeorm';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import {
  REFRESH_TOKEN_EXPIRES_IN,
  TOKEN_TYPE,
  isTokenType,
  predatesPasswordChange,
} from './token-type';
import { RefreshToken } from './entities/refresh-token.entity';

interface LoginUser {
  id: string;
  name: string;
  email: string;
  role: string;
  companyId: string | null;
  regionCodes: string[];
}

interface ImpersonateUser {
  email: string;
  sub: string;
  name: string;
  companyId: string | null;
  role: string;
  regionCodes: string[];
}

interface LoginResponse {
  accessToken: string;
  refreshToken?: string;
  user: {
    id: string;
    name: string;
    email: string;
    role: string;
    companyId: string | null;
  };
  regions: Region[];
  defaultRegionCode: string;
  companyName: string | null;
  subscriptionTier: SubscriptionTier | null;
  lockState: CompanyLockState | null;
  whatsappConfigured: boolean;
}

interface BootstrapResponse {
  user: {
    id: string;
    name: string;
    email: string;
    role: string;
    companyId: string | null;
  };
  regions: Region[];
  defaultRegionCode: string;
  companyName: string | null;
  subscriptionTier: SubscriptionTier | null;
  lockState: CompanyLockState | null;
  whatsappConfigured: boolean;
}

interface CompanyContext {
  regions: Region[];
  defaultRegionCode: string;
  /** Empty string until onboarding names the company; null without a company. */
  companyName: string | null;
  subscriptionTier: SubscriptionTier | null;
  /** Write-lock/banner state for the tenant app; null without a company. */
  lockState: CompanyLockState | null;
  /** Server-level: whether WhatsApp env vars are configured. Same for every company. */
  whatsappConfigured: boolean;
}

interface JwtPayload {
  email: string;
  sub: string;
  companyId: string | null;
  role: string;
  impersonatedBy?: string;
}

interface RefreshClaims {
  sub: string;
  jti?: string;
  iat?: number;
}

interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    private readonly companiesService: CompaniesService,
    private readonly lockStateService: LockStateService,
    private readonly dataSource: DataSource,
    private readonly systemEmail: SystemEmailService,
    @InjectRepository(RefreshToken)
    private readonly refreshTokens: Repository<RefreshToken>,
  ) {}

  async validateUser(
    email: string,
    pass: string,
  ): Promise<Omit<User, 'password'> | null> {
    const user = await this.usersService.findByEmail(email);
    if (
      user?.isActive &&
      user.password &&
      (await bcrypt.compare(pass, user.password))
    ) {
      const { password, ...result } = user;
      return result;
    }
    return null;
  }

  // Intersected with company regions so a stale assignment cannot resurface a dropped region.
  private assignedRegionCodes(
    userCodes: string[],
    companyCodes: string[],
  ): string[] {
    const assigned = new Set(userCodes);
    return companyCodes.filter((code) => assigned.has(code));
  }

  private async resolveCompanyContext(
    companyId: string | null,
    user?: { role: string; regionCodes: string[] },
  ): Promise<CompanyContext> {
    const company = companyId
      ? await this.companiesService.findOne(companyId)
      : null;

    const companyCodes = company?.activeRegions ?? [];
    // Non-admins only get assigned regions, so the switcher cannot offer a region they cannot read.
    const codes =
      !user || seesAllRegions(user.role)
        ? companyCodes
        : this.assignedRegionCodes(user.regionCodes, companyCodes);

    // A default the user is not assigned to would be rewritten away on the first request.
    const companyDefault = company?.defaultRegionCode ?? '';
    const defaultRegionCode =
      companyDefault && codes.includes(companyDefault)
        ? companyDefault
        : (codes[0] ?? companyDefault);

    return {
      regions: resolveRegions(codes),
      defaultRegionCode,
      companyName: company?.name ?? null,
      subscriptionTier: company?.subscriptionTier ?? null,
      // Read-time evaluation; drives the tenant lock/grace banner.
      lockState: companyId
        ? await this.lockStateService.getLockState(companyId)
        : null,
      whatsappConfigured: isWhatsappConfigured(),
    };
  }

  async login(user: LoginUser): Promise<LoginResponse> {
    const payload: JwtPayload = {
      email: user.email,
      sub: user.id,
      companyId: user.companyId,
      role: user.role,
    };

    const context = await this.resolveCompanyContext(user.companyId, {
      role: user.role,
      regionCodes: user.regionCodes,
    });

    return {
      ...(await this.issueTokens(payload)),
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        companyId: user.companyId,
      },
      ...context,
    };
  }

  async getBootstrap(
    userId: string,
    companyId: string | null,
  ): Promise<BootstrapResponse> {
    const user = await this.usersService.findOne(
      userId,
      companyId ?? undefined,
    );
    const context = await this.resolveCompanyContext(user.companyId, {
      role: user.role,
      regionCodes: user.regionCodes,
    });

    return {
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        companyId: user.companyId,
      },
      ...context,
    };
  }

  // Rotation in one transaction: a failed insert rolls back the revocation, so the client can retry.
  async refresh(refreshToken: string): Promise<TokenPair> {
    return this.dataSource.transaction(async (manager) => {
      const claims = await this.revokeRefreshToken(refreshToken, manager);
      if (!claims) {
        throw new UnauthorizedException('Invalid refresh token');
      }

      const user = await this.usersService.findByIdWithCompany(claims.sub);
      if (
        !user?.isActive ||
        (user.role !== Role.SUPER_ADMIN && !user.company?.isActive)
      ) {
        throw new UnauthorizedException('User or company is inactive');
      }

      // A rotation in flight during a password change can insert a row the revocation missed.
      const changedAt = await this.usersService.findPasswordChangedAt(user.id);
      if (predatesPasswordChange(claims.iat, changedAt)) {
        throw new UnauthorizedException('Password changed, sign in again');
      }

      return this.issueTokens(
        {
          email: user.email,
          sub: user.id,
          companyId: user.companyId,
          role: user.role,
        },
        manager,
      );
    });
  }

  // Idempotent: an invalid or already revoked token leaves nothing to revoke.
  async logout(refreshToken: string): Promise<{ message: string }> {
    await this.revokeRefreshToken(refreshToken);
    return { message: 'Logged out successfully' };
  }

  // Deleting the row is the revocation; claims only when a live row was deleted.
  private async revokeRefreshToken(
    token: string,
    manager?: EntityManager,
  ): Promise<RefreshClaims | null> {
    const claims = await this.jwtService
      .verifyAsync<RefreshClaims>(token)
      .catch(() => null);
    if (!claims?.jti || !isTokenType(claims, TOKEN_TYPE.REFRESH)) return null;
    const { affected } = await this.refreshTokenRepo(manager).delete({
      userId: claims.sub,
      tokenHash: this.hashTokenId(claims.jti),
    });
    return affected ? claims : null;
  }

  private refreshTokenRepo(manager?: EntityManager): Repository<RefreshToken> {
    return manager ? manager.getRepository(RefreshToken) : this.refreshTokens;
  }

  private hashTokenId(jti: string): string {
    return crypto.createHash('sha256').update(jti).digest('hex');
  }

  private signAccessToken(payload: JwtPayload): string {
    return this.jwtService.sign({ ...payload, typ: TOKEN_TYPE.ACCESS });
  }

  // Stores only a hash of the refresh token's jti; the user's expired rows are pruned on the way.
  private async issueTokens(
    payload: JwtPayload,
    manager?: EntityManager,
  ): Promise<TokenPair> {
    const repo = this.refreshTokenRepo(manager);
    const jti = crypto.randomUUID();
    // Only the subject: refresh re-reads the user row for everything else.
    const refreshToken = this.jwtService.sign(
      { sub: payload.sub, typ: TOKEN_TYPE.REFRESH, jti },
      { expiresIn: REFRESH_TOKEN_EXPIRES_IN },
    );
    const { exp } = this.jwtService.decode<{ exp: number }>(refreshToken);

    await repo.delete({ userId: payload.sub, expiresAt: LessThan(new Date()) });
    await repo.insert({
      userId: payload.sub,
      tokenHash: this.hashTokenId(jti),
      expiresAt: new Date(exp * 1000),
    });

    return { accessToken: this.signAccessToken(payload), refreshToken };
  }

  async impersonateLogin(
    user: ImpersonateUser,
    impersonatedBy: string,
  ): Promise<LoginResponse> {
    const payload: JwtPayload = {
      email: user.email,
      sub: user.sub,
      companyId: user.companyId,
      role: user.role,
      impersonatedBy,
    };

    const context = await this.resolveCompanyContext(user.companyId, {
      role: user.role,
      regionCodes: user.regionCodes,
    });

    // No refresh token: impersonation ends when its access token expires.
    return {
      accessToken: this.signAccessToken(payload),
      user: {
        id: user.sub,
        name: user.name,
        email: user.email,
        role: user.role,
        companyId: user.companyId,
      },
      ...context,
    };
  }

  async forgotPassword(email: string): Promise<{ message: string }> {
    const user = await this.usersService.findByEmail(email);

    if (user) {
      const token = crypto.randomBytes(32).toString('hex');
      const expires = new Date(Date.now() + 60 * 60 * 1000);

      await this.usersService.updateResetToken(user.id, token, expires);

      const appUrl = envString('APP_URL', 'http://localhost:4200').replace(
        /\/$/,
        '',
      );
      const resetUrl = `${appUrl}/reset-password?token=${token}`;
      // Best-effort: never let an email failure change the generic response below.
      try {
        await this.systemEmail.sendPasswordReset(
          { email: user.email, name: user.name },
          resetUrl,
          60,
        );
      } catch (err) {
        this.logger.error(
          `Password reset email failed for ${email}: ${errorMessage(err)}`,
        );
      }
    }

    // Always return success to avoid leaking whether email exists
    return {
      message: 'If the email exists, a password reset link has been sent.',
    };
  }

  // Ends every session of the user, then issues a pair so the calling browser stays signed in.
  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
  ): Promise<TokenPair> {
    const user = await this.usersService.findByIdForAuth(userId);
    if (!user?.isActive) {
      throw new UnauthorizedException('User no longer exists or is inactive');
    }
    if (!user.password) {
      throw new BadRequestException(
        'This account has no password yet. Log out and use Forgot Password to set one.',
      );
    }
    // 400, not 401: the client treats a 401 as an expired session.
    if (!(await bcrypt.compare(currentPassword, user.password))) {
      throw new BadRequestException('Current password is incorrect');
    }

    // If issuing tokens fails after this, the caller signs in with the new password.
    await this.usersService.updatePassword(
      user.id,
      await bcrypt.hash(newPassword, 12),
    );

    return this.issueTokens({
      email: user.email,
      sub: user.id,
      companyId: user.companyId,
      role: user.role,
    });
  }

  async resetPassword(
    token: string,
    newPassword: string,
  ): Promise<{ message: string }> {
    const user = await this.usersService.findByResetToken(token);

    if (!user) {
      throw new BadRequestException('Invalid or expired reset token');
    }

    if (!user.resetPasswordExpires || user.resetPasswordExpires < new Date()) {
      throw new BadRequestException('Invalid or expired reset token');
    }

    const hashedPassword = await bcrypt.hash(newPassword, 12);
    await this.usersService.updatePassword(user.id, hashedPassword);
    await this.usersService.updateResetToken(user.id, null, null);

    return { message: 'Password has been reset successfully.' };
  }

  async register(dto: RegisterDto): Promise<LoginResponse> {
    const existingUser = await this.usersService.findByEmail(dto.email);
    if (existingUser) {
      throw new ConflictException('Email already registered');
    }

    const result = await this.dataSource.transaction(async (manager) => {
      const companyRepo = manager.getRepository('Company');
      const userRepo = manager.getRepository('User');

      const company = companyRepo.create({
        name: '',
        slug: generateCompanySlug(),
        defaultRegionCode: null,
        activeRegions: [],
        // First-touch attribution; immutable after this write.
        marketerCode: dto.marketerCode?.trim() || null,
      });
      const savedCompany = await companyRepo.save(company);

      const hashedPassword = await bcrypt.hash(dto.password, 12);
      const user = userRepo.create({
        name: dto.userName,
        email: dto.email,
        password: hashedPassword,
        role: Role.COMPANY_ADMIN,
        companyId: savedCompany.id,
      });
      const savedUser = await userRepo.save(user);

      const payload = {
        email: savedUser.email,
        sub: savedUser.id,
        companyId: savedCompany.id,
        role: savedUser.role,
      };

      return {
        ...(await this.issueTokens(payload, manager)),
        user: {
          id: savedUser.id,
          name: savedUser.name,
          email: savedUser.email,
          role: savedUser.role,
          companyId: savedCompany.id,
        },
        regions: [],
        defaultRegionCode: '',
        companyName: '',
        subscriptionTier: savedCompany.subscriptionTier,
        // A company created this instant cannot be locked.
        lockState: null,
        whatsappConfigured: isWhatsappConfigured(),
      };
    });

    void this.sendWelcomeEmail(result.user);

    return result;
  }

  // Sent post-commit so a mail failure never blocks signup or holds the transaction open.
  async sendWelcomeEmail(user: { email: string; name: string }): Promise<void> {
    try {
      await this.systemEmail.sendWelcome({
        email: user.email,
        name: user.name,
      });
    } catch (err) {
      this.logger.error(
        `Welcome email failed for ${user.email}: ${errorMessage(err)}`,
      );
    }
  }
}
