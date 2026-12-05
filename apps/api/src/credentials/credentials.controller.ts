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
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Platform } from '@prisma/client';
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

  @Delete(':platform')
  @HttpCode(HttpStatus.NO_CONTENT)
  async disconnect(@CurrentUser() user: AuthenticatedUser, @Param('platform') platform: string) {
    const parsed = PLATFORM_BY_SLUG[platform.toLowerCase()];
    if (!parsed) throw new BadRequestException(`Unknown platform: ${platform}.`);
    await this.credentials.disconnect(user.id, parsed);
  }
}
