import { Platform } from '@prisma/client';
import { IsEnum, IsInt, IsOptional, Max, Min } from 'class-validator';
import { AI_OPERATIONS, MAX_ALTERNATIVES, type AiOperation } from './ai.types.js';

export class AiOperationDto {
  @IsEnum(AI_OPERATIONS)
  operation!: AiOperation;

  /** Required for ADAPT. Optional for REVIEW, which then checks that platform's limits. */
  @IsOptional()
  @IsEnum(Platform)
  platform?: Platform;

  /** ALTERNATIVES only. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_ALTERNATIVES)
  count?: number;
}
