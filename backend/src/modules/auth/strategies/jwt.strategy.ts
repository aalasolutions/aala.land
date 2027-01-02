import { ExtractJwt, Strategy } from 'passport-jwt';
import { PassportStrategy } from '@nestjs/passport';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from '../../users/entities/user.entity';
import { Company } from '../../companies/entities/company.entity';
import { Role } from '../../../shared/enums/roles.enum';
import { TOKEN_TYPE, isTokenType, predatesPasswordChange } from '../token-type';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    private readonly configService: ConfigService,
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
    @InjectRepository(Company)
    private readonly companiesRepository: Repository<Company>,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: configService.getOrThrow<string>('JWT_SECRET'),
    });
  }

  async validate(payload: {
    sub: string;
    email: string;
    companyId: string | null;
    role: string;
    impersonatedBy?: string;
    typ?: string;
    iat?: number;
  }) {
    if (!isTokenType(payload, TOKEN_TYPE.ACCESS)) {
      throw new UnauthorizedException('Access token required');
    }

    const user = await this.usersRepository.findOne({
      where: { id: payload.sub },
      select: {
        id: true,
        email: true,
        role: true,
        companyId: true,
        isActive: true,
        regionCodes: true,
        passwordChangedAt: true,
      },
    });

    if (!user || !user.isActive) {
      throw new UnauthorizedException('User no longer exists or is inactive');
    }

    if (predatesPasswordChange(payload.iat, user.passwordChangedAt)) {
      throw new UnauthorizedException('Password changed, sign in again');
    }

    if (user.role !== Role.SUPER_ADMIN) {
      if (!user.companyId) {
        throw new UnauthorizedException(
          'User is not associated with a company',
        );
      }

      const company = await this.companiesRepository.findOne({
        where: { id: user.companyId },
        select: {
          id: true,
          isActive: true,
        },
      });

      if (!company || !company.isActive) {
        throw new UnauthorizedException(
          'Company no longer exists or is inactive',
        );
      }
    }

    return {
      userId: user.id,
      email: user.email,
      companyId: user.companyId,
      role: user.role,
      regionCodes: user.regionCodes ?? [],
    };
  }
}
