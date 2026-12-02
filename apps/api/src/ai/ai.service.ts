import {
  BadGatewayException,
  BadRequestException,
  GatewayTimeoutException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service.js';
import { PLATFORM_CHAR_LIMITS, isEditable } from '../posts/post-rules.js';
import { AiInvalidResponseError, validateAiResult } from './ai-response.js';
import {
  AI_PROMPT_VERSION,
  AI_PROVIDER,
  DEFAULT_ALTERNATIVES,
  type AIWritingProvider,
  type AiRequest,
  type AiResult,
  type TextLanguage,
} from './ai.types.js';
import type { AiOperationDto } from './dto.js';
import { detectLanguage } from './language.js';

export interface AiSuggestion {
  operation: AiOperationDto['operation'];
  postId: string;
  /** Send this as `baseVersionId` when accepting the suggestion. */
  baseVersionId: string;
  /** False when the post can no longer be edited, so the suggestion cannot be applied. */
  editable: boolean;
  provider: string;
  promptVersion: string;
  language: TextLanguage;
  platform: string | null;
  original: string;
  result: AiResult;
}

/**
 * Runs AI operations against the saved draft of a post. A suggestion is
 * returned, never stored: the post only changes when the user accepts it
 * through `PATCH /posts/:id` with `source: AI_ACCEPTED`.
 */
@Injectable()
export class AiService {
  private readonly timeoutMs: number;
  private readonly maxInputChars: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Inject(AI_PROVIDER) private readonly provider: AIWritingProvider,
  ) {
    this.timeoutMs = this.config.get<number>('AI_TIMEOUT_MS') ?? 15000;
    this.maxInputChars = this.config.get<number>('AI_MAX_INPUT_CHARS') ?? 10000;
  }

  async run(userId: string, postId: string, dto: AiOperationDto): Promise<AiSuggestion> {
    const post = await this.prisma.post.findFirst({
      where: { id: postId, userId },
      include: { versions: { orderBy: { number: 'desc' }, take: 1 } },
    });
    const version = post?.versions[0];
    if (!post || !version) throw new NotFoundException('Post not found.');

    const text = version.content;
    if (text.trim().length === 0) throw new BadRequestException('The post has no content yet.');
    if (text.length > this.maxInputChars) {
      throw new BadRequestException(
        `The post is longer than the ${this.maxInputChars} characters the AI assistant accepts.`,
      );
    }
    if (dto.operation === 'ADAPT' && !dto.platform) {
      throw new BadRequestException('platform is required to adapt a post.');
    }

    const request: AiRequest = {
      operation: dto.operation,
      text,
      language: detectLanguage(text),
      promptVersion: AI_PROMPT_VERSION,
      ...(dto.platform
        ? { platform: dto.platform, platformLimit: PLATFORM_CHAR_LIMITS[dto.platform] }
        : {}),
      ...(dto.operation === 'ALTERNATIVES' ? { count: dto.count ?? DEFAULT_ALTERNATIVES } : {}),
    };

    const result = await this.callProvider(request);
    return {
      operation: dto.operation,
      postId,
      baseVersionId: version.id,
      editable: isEditable(post.status),
      provider: this.provider.name,
      promptVersion: AI_PROMPT_VERSION,
      language: request.language,
      platform: dto.platform ?? null,
      original: text,
      result,
    };
  }

  private async callProvider(request: AiRequest): Promise<AiResult> {
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new GatewayTimeoutException('The AI provider took too long. Try again.'));
      }, this.timeoutMs);
    });
    try {
      const raw = await Promise.race([
        this.provider.run(request, { signal: controller.signal }),
        timeout,
      ]);
      return validateAiResult(request.operation, raw, request);
    } catch (err) {
      if (err instanceof GatewayTimeoutException) throw err;
      if (err instanceof AiInvalidResponseError) {
        throw new BadGatewayException('The AI provider returned an unusable response.');
      }
      throw new BadGatewayException('The AI provider failed. Try again.');
    } finally {
      clearTimeout(timer);
    }
  }
}
