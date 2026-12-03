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
import { IsString, MaxLength } from 'class-validator';
import { AuthModule } from '../auth/auth.module.js';
import { CurrentUser, JwtAuthGuard, type AuthenticatedUser } from '../auth/jwt-auth.guard.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  ALLOWED_IMAGE_TYPES,
  MAX_MEDIA_BYTES,
  MEDIA_STORAGE,
  mediaStorageFromEnv,
  type MediaStorage,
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

/**
 * Images attached to a post. Bytes go to the media storage; the row keeps the
 * URL so the workspace, and later the publishers, can show and use the image.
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

  async upload(userId: string, postId: string, dto: UploadMediaDto) {
    await this.assertPost(userId, postId);
    if (!(ALLOWED_IMAGE_TYPES as readonly string[]).includes(dto.contentType)) {
      throw new BadRequestException(
        `Only ${ALLOWED_IMAGE_TYPES.join(', ')} can be attached to a post.`,
      );
    }
    const data = Buffer.from(dto.data, 'base64');
    if (data.length === 0) throw new BadRequestException('The image is empty.');
    if (data.length > MAX_MEDIA_BYTES) {
      throw new BadRequestException(
        `Images are limited to ${Math.round(MAX_MEDIA_BYTES / (1024 * 1024))} MB.`,
      );
    }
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
        bytes: data.length,
        filename: dto.filename,
        mock: stored.mock,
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

  /** Uploads one image and attaches it to the post. */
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
