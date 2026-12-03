import { Platform, PostStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsDate,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { PaginationQuery } from '../common/pagination.js';
import { MAX_CONTENT_LENGTH } from './post-rules.js';

export class CreatePostDto {
  @IsString()
  @MaxLength(MAX_CONTENT_LENGTH)
  content: string = '';

  @IsOptional()
  @IsUUID()
  campaignId?: string;

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(4)
  @IsEnum(Platform, { each: true })
  targetPlatforms?: Platform[];
}

export class UpdatePostDto {
  @IsOptional()
  @IsString()
  @MaxLength(MAX_CONTENT_LENGTH)
  content?: string;

  /**
   * Version the editor (or an AI suggestion) was based on. When set and it is
   * no longer the current version, the update is rejected with 409 so
   * nothing is silently overwritten.
   */
  @IsOptional()
  @IsUUID()
  baseVersionId?: string;

  /**
   * Where the new content came from. `AI_ACCEPTED` records that the user
   * accepted an AI suggestion and requires `baseVersionId`.
   */
  @IsOptional()
  @IsIn(['USER', 'AI_ACCEPTED'])
  source?: 'USER' | 'AI_ACCEPTED';

  /** Pass null to detach the post from its campaign. */
  @IsOptional()
  @IsUUID()
  campaignId?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(4)
  @IsEnum(Platform, { each: true })
  targetPlatforms?: Platform[];
}

export class ChangeStatusDto {
  @IsEnum(PostStatus)
  status!: PostStatus;

  /** Required (and must be in the future) when moving to SCHEDULED. */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  scheduledAt?: Date;

  /** Reviewer note stored with the approval round (request, approval or changes). */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class ListPostsQuery extends PaginationQuery {
  @IsOptional()
  @IsEnum(PostStatus)
  status?: PostStatus;

  @IsOptional()
  @IsUUID()
  campaignId?: string;

  @IsOptional()
  @IsEnum(Platform)
  platform?: Platform;

  /** Case-insensitive match on the content of any version of the post. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;
}
