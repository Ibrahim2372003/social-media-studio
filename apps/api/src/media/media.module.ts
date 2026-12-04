import {
  BadGatewayException,
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  Body,
  Controller,
  Delete,
  Module,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { AuthModule } from '../auth/auth.module.js';
import { CurrentUser, JwtAuthGuard, type AuthenticatedUser } from '../auth/jwt-auth.guard.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  ALLOWED_IMAGE_TYPES,
  ALLOWED_VIDEO_TYPES,
  MAX_VIDEO_SECONDS,
  MEDIA_STORAGE,
  MIN_VIDEO_SECONDS,
  MediaClaimError,
  maxBytesFor,
  mediaKindFor,
  mediaStorageFromEnv,
  type MediaKind,
  type MediaStorage,
  type SignedUpload,
} from './media.storage.js';

export class UploadMediaDto {
  /** Original file name, shown in the workspace. */
  @IsString()
  @MaxLength(200)
  filename!: string;

  /** A MIME type from the allowed image list. */
  @IsString()
  @MaxLength(100)
  contentType!: string;

  /** The image bytes, base64 encoded (no data: prefix). */
  @IsString()
  data!: string;
}

/** What the browser sends back after uploading the file to the image store itself. */
export class RegisterMediaDto {
  /** Provider-side id, e.g. `social-media-studio/<userId>/photo`. */
  @IsString()
  @MaxLength(400)
  publicId!: string;

  /** The provider URL the browser was given for the stored file. */
  @IsString()
  @MaxLength(600)
  url!: string;

  @IsString()
  @MaxLength(100)
  contentType!: string;

  @IsString()
  @MaxLength(200)
  filename!: string;

  /** Size the browser measured; the store's own answer wins when it has one. */
  @IsInt()
  @Min(1)
  bytes!: number;

  /** Length of a video in seconds, read in the browser before the upload. */
  @IsOptional()
  @IsInt()
  @Min(1)
  durationSeconds?: number;
}

/** Which kind of file the browser is about to upload. */
export class SignUploadDto {
  @IsOptional()
  @IsIn(['image', 'video'])
  kind?: MediaKind;
}

/**
 * Images and videos attached to a post. The browser uploads the file straight to the media
 * storage with a signature minted here, so the bytes never pass through the API;
 * the row keeps the URL so the workspace, and later the publishers, can show and
 * use the image. The base64 route stays for tests and for clients that cannot
 * upload directly.
 */
@Injectable()
export class MediaService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(MEDIA_STORAGE) private readonly storage: MediaStorage,
  ) {}

  private async assertPost(userId: string, postId: string): Promise<void> {
    const post = await this.prisma.post.findFirst({
      where: { id: postId, userId },
      select: { id: true },
    });
    if (!post) throw new NotFoundException('Post not found.');
  }

  /** Which kind of file this content type is, or a clear 400 when we do not take it. */
  private kindOf(contentType: string): MediaKind {
    const kind = mediaKindFor(contentType);
    if (!kind) {
      throw new BadRequestException(
        `Only ${[...ALLOWED_IMAGE_TYPES, ...ALLOWED_VIDEO_TYPES].join(', ')} can be attached to a post.`,
      );
    }
    return kind;
  }

  private assertSize(kind: MediaKind, bytes: number): void {
    const max = maxBytesFor(kind);
    if (bytes > max) {
      throw new BadRequestException(
        `${kind === 'video' ? 'Videos' : 'Images'} are limited to ${Math.round(max / (1024 * 1024))} MB.`,
      );
    }
  }

  private assertDuration(kind: MediaKind, seconds: number | undefined): void {
    if (kind !== 'video' || seconds === undefined) return;
    if (seconds < MIN_VIDEO_SECONDS || seconds > MAX_VIDEO_SECONDS) {
      throw new BadRequestException(
        `Videos must run between ${MIN_VIDEO_SECONDS} seconds and ${MAX_VIDEO_SECONDS / 60} minutes.`,
      );
    }
  }

  async upload(userId: string, postId: string, dto: UploadMediaDto) {
    await this.assertPost(userId, postId);
    // Videos only travel the direct route: a 100 MB file would never fit a JSON
    // body, so this path stays images-only in practice.
    const kind = this.kindOf(dto.contentType);
    const data = Buffer.from(dto.data, 'base64');
    if (data.length === 0) throw new BadRequestException('The file is empty.');
    this.assertSize(kind, data.length);
    let stored;
    try {
      stored = await this.storage.upload(userId, {
        data,
        contentType: dto.contentType,
        filename: dto.filename,
      });
    } catch (error) {
      // The image store refusing a file is an upstream failure, not ours: say so
      // plainly instead of letting it surface as a bare 500.
      throw new BadGatewayException(
        `The image store rejected the upload: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return this.prisma.postMedia.create({
      data: {
        postId,
        userId,
        url: stored.url,
        publicId: stored.publicId,
        contentType: dto.contentType,
        kind: kind.toUpperCase(),
        bytes: data.length,
        filename: dto.filename,
        mock: stored.mock,
      },
    });
  }

  /**
   * Hands the browser a signature for one upload. The folder is fixed to this
   * user, so a leaked signature cannot be pointed at anyone else's files, and
   * the timestamp gives it roughly an hour of life.
   */
  async signUpload(
    userId: string,
    postId: string,
    kind: MediaKind = 'image',
  ): Promise<SignedUpload> {
    await this.assertPost(userId, postId);
    return this.storage.sign(userId, kind);
  }

  /** Records an upload the browser made itself, once we have confirmed it is ours. */
  async register(userId: string, postId: string, dto: RegisterMediaDto) {
    await this.assertPost(userId, postId);
    const kind = this.kindOf(dto.contentType);
    this.assertDuration(kind, dto.durationSeconds);
    let claimed;
    try {
      claimed = await this.storage.claim(userId, dto);
    } catch (error) {
      if (error instanceof MediaClaimError) {
        throw error.reason === 'invalid'
          ? new BadRequestException(error.message)
          : new BadGatewayException(error.message);
      }
      throw new BadGatewayException(
        `The image store rejected the upload: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    this.assertSize(kind, claimed.bytes);
    return this.prisma.postMedia.create({
      data: {
        postId,
        userId,
        url: claimed.url,
        publicId: claimed.publicId,
        contentType: dto.contentType,
        kind: kind.toUpperCase(),
        durationSeconds: kind === 'video' ? (dto.durationSeconds ?? null) : null,
        bytes: claimed.bytes,
        filename: dto.filename,
        mock: claimed.mock,
      },
    });
  }

  async remove(userId: string, postId: string, mediaId: string) {
    const media = await this.prisma.postMedia.findFirst({
      where: { id: mediaId, postId, userId },
    });
    if (!media) throw new NotFoundException('Image not found.');
    await this.prisma.postMedia.delete({ where: { id: media.id } });
    return { id: media.id, deleted: true };
  }
}

@ApiTags('media')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('posts')
export class MediaController {
  constructor(private readonly media: MediaService) {}

  /** Signs one direct upload so the browser can send the file to the store itself. */
  @Post(':id/media/signature')
  signature(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SignUploadDto,
  ) {
    return this.media.signUpload(user.id, id, dto.kind ?? 'image');
  }

  /** Records a direct upload. The bytes never reach this endpoint. */
  @Post(':id/media/register')
  register(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RegisterMediaDto,
  ) {
    return this.media.register(user.id, id, dto);
  }

  /** Uploads one image through the API (base64). Kept for tests and simple clients. */
  @Post(':id/media')
  upload(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UploadMediaDto,
  ) {
    return this.media.upload(user.id, id, dto);
  }

  /** Removes the attachment row; the stored asset is left in place. */
  @Delete(':id/media/:mediaId')
  remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('mediaId', ParseUUIDPipe) mediaId: string,
  ) {
    return this.media.remove(user.id, id, mediaId);
  }
}

@Module({
  imports: [AuthModule],
  controllers: [MediaController],
  providers: [
    MediaService,
    {
      provide: MEDIA_STORAGE,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        mediaStorageFromEnv({
          CLOUDINARY_CLOUD_NAME: config.get<string>('CLOUDINARY_CLOUD_NAME'),
          CLOUDINARY_API_KEY: config.get<string>('CLOUDINARY_API_KEY'),
          CLOUDINARY_API_SECRET: config.get<string>('CLOUDINARY_API_SECRET'),
          CLOUDINARY_FOLDER: config.get<string>('CLOUDINARY_FOLDER'),
          CLOUDINARY_API_BASE_URL: config.get<string>('CLOUDINARY_API_BASE_URL'),
          NODE_ENV: config.get<string>('NODE_ENV'),
        }),
    },
  ],
  exports: [MediaService],
})
export class MediaModule {}
