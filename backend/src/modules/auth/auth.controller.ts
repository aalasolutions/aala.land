import {
  Controller,
  Post,
  Body,
  UnauthorizedException,
  Get,
  UseGuards,
  Request,
  HttpCode,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthService } from './auth.service';
import { ImpersonateService } from './impersonate.service';
import { AuthGoogleService } from './auth-google.service';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RolesGuard } from '@shared/guards/roles.guard';
import { Roles } from '@shared/decorators/roles.decorator';
import { Role } from '@shared/enums/roles.enum';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { ImpersonateDto } from './dto/impersonate.dto';
import { GoogleLoginDto } from './dto/google-login.dto';
import { GoogleSignupDto } from './dto/google-signup.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { AuthenticatedRequest } from '@shared/interfaces/authenticated-request.interface';

@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
  private readonly logger = new Logger(AuthController.name);

  constructor(
    private readonly authService: AuthService,
    private readonly impersonateService: ImpersonateService,
    private readonly googleService: AuthGoogleService,
  ) {}

  // Stricter per-IP throttle than the global 100/min to curb credential stuffing and signup spam.
  @Post('register')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Register a new company and admin user' })
  async register(@Body() registerDto: RegisterDto) {
    return this.authService.register(registerDto);
  }

  @Post('login')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Login with email and password' })
  async login(@Body() loginDto: LoginDto) {
    const user = await this.authService.validateUser(
      loginDto.email,
      loginDto.password,
    );
    if (!user) {
      throw new UnauthorizedException('Invalid credentials');
    }
    return this.authService.login(user);
  }

  @Post('google')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Login with Google ID token for an existing account',
  })
  async googleLogin(@Body() dto: GoogleLoginDto) {
    return this.googleService.googleLogin(dto.idToken);
  }

  @Post('google/signup')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Sign up with Google and create a company admin account',
  })
  async googleSignup(@Body() dto: GoogleSignupDto) {
    return this.googleService.googleSignup(dto.idToken, dto.marketerCode);
  }

  @UseGuards(JwtAuthGuard)
  @Post('google/link')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Link Google account to current user' })
  async linkGoogleAccount(
    @Request() req: AuthenticatedRequest,
    @Body() dto: GoogleLoginDto,
  ) {
    return this.googleService.linkGoogleAccount(req.user.userId, dto.idToken);
  }

  // No JwtAuthGuard: the access token may already be expired; the refresh token is verified instead.
  @Post('refresh')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Exchange a refresh token for a new token pair' })
  async refresh(@Body() dto: RefreshTokenDto) {
    return this.authService.refresh(dto.refreshToken);
  }

  // No JwtAuthGuard: revocation must work after the access token expired; the refresh token is verified instead.
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Logout and revoke the given refresh token' })
  async logout(@Body() dto: RefreshTokenDto) {
    return this.authService.logout(dto.refreshToken);
  }

  @UseGuards(JwtAuthGuard)
  @Get('profile')
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Get fresh account bootstrap bundle: user, role, regions, subscription tier',
  })
  async getProfile(@Request() req: AuthenticatedRequest) {
    return this.authService.getBootstrap(req.user.userId, req.user.companyId);
  }

  @Post('forgot-password')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Request a password reset token' })
  async forgotPassword(@Body() dto: ForgotPasswordDto) {
    return this.authService.forgotPassword(dto.email);
  }

  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reset password using a valid token' })
  async resetPassword(@Body() dto: ResetPasswordDto) {
    return this.authService.resetPassword(dto.token, dto.newPassword);
  }

  // Throttled: the current password must not be guessable from a stolen session.
  @UseGuards(JwtAuthGuard)
  @Post('change-password')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Change own password, end all sessions, return a new token pair',
  })
  async changePassword(
    @Request() req: AuthenticatedRequest,
    @Body() dto: ChangePasswordDto,
  ) {
    return this.authService.changePassword(
      req.user.userId,
      dto.currentPassword,
      dto.newPassword,
    );
  }

  @Post('impersonate')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Impersonate another user - SUPER_ADMIN only' })
  async impersonate(
    @Request() req: AuthenticatedRequest,
    @Body() payload: ImpersonateDto,
  ) {
    const { userId } = payload;
    this.logger.log(
      `Impersonate request: userId="${userId}" by ${req.user.userId}`,
    );
    const user = await this.impersonateService.impersonate(userId);
    this.logger.log(
      `User ${req.user.userId} impersonated user ${user.sub} (email: ${user.email})`,
    );
    return this.authService.impersonateLogin(user, req.user.userId);
  }
}
