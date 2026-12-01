import {
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { CurrentUser, JwtAuthGuard, type AuthenticatedUser } from '../auth/jwt-auth.guard.js';
import { assertIdempotencyKey, PublishingService } from './publishing.service.js';

@ApiTags('publishing')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('posts')
export class PublishingController {
  constructor(private readonly publishing: PublishingService) {}

  /**
   * Publishes the post's current version to its target platforms. Safe to
   * retry with the same Idempotency-Key: the original result is replayed.
   */
  @Post(':id/publish')
  @HttpCode(HttpStatus.OK)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  publish(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.publishing.publish(user.id, id, assertIdempotencyKey(key));
  }

  @Get(':id/deliveries')
  deliveries(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.publishing.listDeliveries(user.id, id);
  }
}

@ApiTags('deliveries')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('deliveries')
export class DeliveriesController {
  constructor(private readonly publishing: PublishingService) {}

  @Get(':id')
  get(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.publishing.getDelivery(user.id, id);
  }

  /** Runs the next attempt now, from RETRY_WAITING or FAILED. */
  @Post(':id/retry')
  @HttpCode(HttpStatus.OK)
  retry(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.publishing.retry(user.id, id);
  }

  /** Resolves an ambiguous outcome with an idempotent retry (same key). */
  @Post(':id/reconcile')
  @HttpCode(HttpStatus.OK)
  reconcile(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.publishing.reconcile(user.id, id);
  }
}
