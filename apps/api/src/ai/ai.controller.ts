import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, JwtAuthGuard, type AuthenticatedUser } from '../auth/jwt-auth.guard.js';
import { AiService } from './ai.service.js';
import { AiOperationDto } from './dto.js';

@ApiTags('ai')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('posts/:id/ai')
export class AiController {
  constructor(private readonly ai: AiService) {}

  /** Returns a suggestion for the post's current version. Nothing is saved. */
  @Post()
  @HttpCode(HttpStatus.OK)
  run(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AiOperationDto,
  ) {
    return this.ai.run(user.id, id, dto);
  }
}
