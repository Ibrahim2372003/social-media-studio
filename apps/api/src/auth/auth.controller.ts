import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthService, AuthTokens, SessionTokens } from './auth.service.js';
import { CurrentUser, JwtAuthGuard, type AuthenticatedUser } from './jwt-auth.guard.js';
import { LoginDto, RefreshTokenDto, RegisterDto } from './dto.js';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly prisma: PrismaService,
  ) {}

  @Post('register')
  @ApiCreatedResponse({ description: 'Account created; returns token pair.' })
  register(@Body() dto: RegisterDto): Promise<AuthTokens> {
    return this.auth.register(dto);
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ description: 'Logged in; returns token pair.' })
  @ApiUnauthorizedResponse({ description: 'Invalid email or password.' })
  login(@Body() dto: LoginDto): Promise<AuthTokens> {
    return this.auth.login(dto);
  }

  /**
   * "Try demo": signs the visitor into a throwaway account of their own,
   * seeded with sample content. The public link on a CV lands here, so a
   * recruiter sees the product instead of a sign-in form.
   */
  @Post('demo')
  @HttpCode(HttpStatus.CREATED)
  @ApiCreatedResponse({ description: 'Demo session created; returns token pair.' })
  demo(@Req() request: Request): Promise<SessionTokens> {
    return this.auth.startDemo(request.ip ?? 'unknown');
  }

  /**
   * Guest mode: read-only tokens over the shared showcase account. Every
   * write from these tokens is refused by GuestReadOnlyGuard.
   */
  @Post('guest')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ description: 'Guest session created; returns read-only tokens.' })
  guest(): Promise<SessionTokens> {
    return this.auth.startGuest();
  }

  /** Leaving the demo deletes the throwaway account and its content. */
  @Delete('demo')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOkResponse({ description: 'Demo account removed.' })
  endDemo(@CurrentUser() user: AuthenticatedUser): Promise<{ deleted: boolean }> {
    return this.auth.endDemo(user);
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ description: 'Rotated token pair.' })
  @ApiUnauthorizedResponse({ description: 'Invalid, expired or reused token.' })
  refresh(@Body() dto: RefreshTokenDto): Promise<AuthTokens> {
    return this.auth.refresh(dto.refreshToken);
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse({ description: 'Refresh token revoked (idempotent).' })
  async logout(@Body() dto: RefreshTokenDto): Promise<void> {
    await this.auth.logout(dto.refreshToken);
  }

  /**
   * Ownership pattern example: the profile is looked up by the id inside the
   * verified access token, so a caller can only ever read their own record.
   * `role` tells the dashboard whether to show the demo banner or the
   * read-only guest notice.
   */
  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOkResponse({ description: 'The authenticated user.' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid access token.' })
  async me(@CurrentUser() user: AuthenticatedUser) {
    const record = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: { id: true, email: true, name: true, createdAt: true },
    });
    // A demo account that was just closed leaves a valid token behind; that
    // is a signed-out session, not a server error.
    if (!record) {
      throw new UnauthorizedException('This account no longer exists.');
    }
    if (user.role === 'GUEST') {
      // A guest has no account of their own to show.
      return { ...record, email: null, name: 'Guest', role: user.role };
    }
    return { ...record, role: user.role };
  }
}
