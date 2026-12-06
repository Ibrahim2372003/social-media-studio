import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import {
  CredentialsController,
  FacebookCallbackController,
  LinkedInCallbackController,
} from './credentials.controller.js';
import { CredentialsService } from './credentials.service.js';
import { FacebookOAuthClient } from './facebook-oauth.client.js';
import { LinkedInOAuthClient } from './linkedin-oauth.client.js';
import { TelegramAccountClient } from './telegram-account.client.js';

/**
 * Per-user platform credentials (docs/credentials.md). The publishing engine
 * imports this module to resolve a delivery's target.
 */
@Module({
  imports: [AuthModule],
  controllers: [CredentialsController, LinkedInCallbackController, FacebookCallbackController],
  providers: [CredentialsService, TelegramAccountClient, LinkedInOAuthClient, FacebookOAuthClient],
  exports: [CredentialsService],
})
export class CredentialsModule {}
