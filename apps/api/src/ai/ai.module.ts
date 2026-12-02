import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthModule } from '../auth/auth.module.js';
import { AiController } from './ai.controller.js';
import { AiService } from './ai.service.js';
import { AI_PROVIDER, type AIWritingProvider } from './ai.types.js';
import { MockAIProvider } from './mock-ai.provider.js';

@Module({
  imports: [AuthModule],
  controllers: [AiController],
  providers: [
    AiService,
    MockAIProvider,
    {
      provide: AI_PROVIDER,
      inject: [ConfigService, MockAIProvider],
      // Only the mock exists until a real provider is chosen (see docs/ai-assistant.md).
      useFactory: (_config: ConfigService, mock: MockAIProvider): AIWritingProvider => mock,
    },
  ],
})
export class AiModule {}
