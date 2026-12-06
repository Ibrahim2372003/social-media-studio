import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Platform } from '@prisma/client';
import type { Response } from 'express';
import { CurrentUser, JwtAuthGuard, type AuthenticatedUser } from '../auth/jwt-auth.guard.js';
import { CredentialsService } from './credentials.service.js';
import { ConnectTelegramDto } from './dto.js';

const PLATFORM_BY_SLUG: Record<string, Platform> = {
  telegram: 'TELEGRAM',
  linkedin: 'LINKEDIN',
  x: 'X',
  facebook: 'FACEBOOK',
  instagram: 'INSTAGRAM',
};

@ApiTags('platform accounts')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('platform-accounts')
export class CredentialsController {
  constructor(private readonly credentials: CredentialsService) {}

  /** Every account the caller connected. Secrets are never included. */
  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.credentials.list(user.id);
  }

  @Post('telegram')
  connectTelegram(@CurrentUser() user: AuthenticatedUser, @Body() dto: ConnectTelegramDto) {
    return this.credentials.connectTelegram(user.id, dto);
  }

  /**
   * Where the LinkedIn connect button sends the browser. The flow itself is
   * LinkedIn's: the API only mints the consent URL and a signed state.
   */
  @Get('linkedin/authorize')
  beginLinkedIn(@CurrentUser() user: AuthenticatedUser) {
    return this.credentials.beginLinkedInConnect(user.id);
  }

  @Delete(':platform')
  @HttpCode(HttpStatus.NO_CONTENT)
  async disconnect(@CurrentUser() user: AuthenticatedUser, @Param('platform') platform: string) {
    const parsed = PLATFORM_BY_SLUG[platform.toLowerCase()];
    if (!parsed) throw new BadRequestException(`Unknown platform: ${platform}.`);
    await this.credentials.disconnect(user.id, parsed);
  }
}

/**
 * The redirect LinkedIn sends the browser back to. It arrives without a bearer
 * token, so it cannot sit behind the guard: the signed `state` proves who
 * started the flow. It always answers with a redirect to the dashboard, never
 * with JSON a person would end up staring at.
 */
@ApiTags('platform accounts')
@Controller('platform-accounts')
export class LinkedInCallbackController {
  constructor(private readonly credentials: CredentialsService) {}

  @Get('linkedin/callback')
  async callback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Query('error_description') errorDescription: string | undefined,
    @Res() response: Response,
  ): Promise<void> {
    const location = await this.credentials.completeLinkedInConnect({
      code,
      state,
      error,
      errorDescription,
    });
    response.redirect(HttpStatus.FOUND, location);
  }
}
