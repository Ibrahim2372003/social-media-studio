import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Post, PostMedia, PostVersion, Prisma } from '@prisma/client';
import { Page, pageArgs } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ChangeStatusDto, CreatePostDto, ListPostsQuery, UpdatePostDto } from './dto.js';
import { assertPublishable, assertTransition, isEditable } from './post-rules.js';

type PostWithLatest = Post & { versions: PostVersion[]; media: PostMedia[] };
const latestVersion = {
  versions: { orderBy: { number: 'desc' }, take: 1 },
  media: { orderBy: { createdAt: 'asc' } },
} as const;

export interface PostView extends Omit<Post, never> {
  currentVersion: PostVersion | null;
  /** Images attached to the post, oldest first. */
  media: PostMedia[];
}

function view(post: PostWithLatest): PostView {
  const { versions, ...rest } = post;
  return { ...rest, currentVersion: versions[0] ?? null, media: post.media };
}

/** Every query is scoped to the owner id taken from the access token. */
@Injectable()
export class PostsService {
  constructor(private readonly prisma: PrismaService) {}

  private async assertCampaignOwned(userId: string, campaignId: string): Promise<void> {
    const found = await this.prisma.campaign.findFirst({
      where: { id: campaignId, userId },
      select: { id: true },
    });
    if (!found) throw new NotFoundException('Campaign not found.');
  }

  private async load(userId: string, id: string): Promise<PostWithLatest> {
    const post = await this.prisma.post.findFirst({
      where: { id, userId },
      include: latestVersion,
    });
    if (!post) throw new NotFoundException('Post not found.');
    return post;
  }

  async create(userId: string, dto: CreatePostDto): Promise<PostView> {
    if (dto.campaignId) await this.assertCampaignOwned(userId, dto.campaignId);
    const post = await this.prisma.post.create({
      data: {
        userId,
        campaignId: dto.campaignId,
        targetPlatforms: dto.targetPlatforms ?? [],
        versions: { create: { number: 1, content: dto.content, source: 'USER' } },
      },
      include: latestVersion,
    });
    return view(post);
  }

  async list(userId: string, q: ListPostsQuery): Promise<Page<PostView>> {
    const where: Prisma.PostWhereInput = {
      userId,
      ...(q.status ? { status: q.status } : {}),
      ...(q.campaignId ? { campaignId: q.campaignId } : {}),
      ...(q.platform ? { targetPlatforms: { has: q.platform } } : {}),
      ...(q.q ? { versions: { some: { content: { contains: q.q, mode: 'insensitive' } } } } : {}),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.post.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        include: latestVersion,
        ...pageArgs(q),
      }),
      this.prisma.post.count({ where }),
    ]);
    return { items: items.map(view), page: q.page, pageSize: q.pageSize, total };
  }

  async get(userId: string, id: string): Promise<PostView> {
    return view(await this.load(userId, id));
  }

  async update(userId: string, id: string, dto: UpdatePostDto): Promise<PostView> {
    const post = await this.load(userId, id);
    if (!isEditable(post.status)) {
      throw new ConflictException(
        `A ${post.status} post cannot be edited. Move it back to DRAFT first.`,
      );
    }
    if (dto.source === 'AI_ACCEPTED' && !dto.baseVersionId) {
      throw new BadRequestException('baseVersionId is required when accepting an AI suggestion.');
    }
    const current = post.versions[0]!;
    if (dto.baseVersionId && dto.baseVersionId !== current.id) {
      throw new ConflictException({
        message: 'The post changed since the version this edit was based on.',
        currentVersionId: current.id,
      });
    }
    if (dto.campaignId) await this.assertCampaignOwned(userId, dto.campaignId);

    const contentChanged = dto.content !== undefined && dto.content !== current.content;
    const data: Prisma.PostUpdateInput = {};
    if (dto.targetPlatforms) data.targetPlatforms = dto.targetPlatforms;
    if (dto.campaignId !== undefined) {
      data.campaign = dto.campaignId ? { connect: { id: dto.campaignId } } : { disconnect: true };
    }
    // Any edit to a READY post needs review again.
    if (post.status === 'READY') data.status = 'DRAFT';
    if (contentChanged) {
      data.versions = {
        create: {
          number: current.number + 1,
          content: dto.content!,
          source: dto.source ?? 'USER',
          parentVersionId: current.id,
        },
      };
    }
    const updated = await this.prisma.post.update({
      where: { id },
      data,
      include: latestVersion,
    });
    return view(updated);
  }

  async changeStatus(userId: string, id: string, dto: ChangeStatusDto): Promise<PostView> {
    const post = await this.load(userId, id);
    assertTransition(post.status, dto.status);
    // A reschedule is the one move that keeps the status. It only makes sense
    // before anything was handed to a publisher, so refuse it once deliveries
    // exist (the post is already publishing and the calendar must not lie).
    if (post.status === 'SCHEDULED' && dto.status === 'SCHEDULED') {
      const deliveries = await this.prisma.delivery.count({ where: { postId: id } });
      if (deliveries > 0) {
        throw new ConflictException(
          'This post is already publishing; it can no longer be rescheduled.',
        );
      }
    }
    const scheduledAt = dto.status === 'SCHEDULED' ? (dto.scheduledAt ?? null) : null;
    const content = post.versions[0]?.content ?? '';
    assertPublishable(dto.status, content, post.targetPlatforms, scheduledAt);
    const data: Prisma.PostUpdateInput = { status: dto.status, scheduledAt };
    // The approval round keeps one note: what the reviewer said last, and when
    // the post entered (or left) the approval step.
    if (dto.status === 'PENDING_APPROVAL') {
      data.approvalRequestedAt = new Date();
      data.approvedAt = null;
      data.approvalNote = dto.note ?? null;
    } else if (dto.status === 'APPROVED') {
      data.approvedAt = new Date();
      if (dto.note) data.approvalNote = dto.note;
    } else if (post.status === 'PENDING_APPROVAL') {
      // Sent back for changes (DRAFT) or withdrawn (READY): the note survives.
      data.approvalRequestedAt = null;
      if (dto.note) data.approvalNote = dto.note;
    }
    const updated = await this.prisma.post.update({
      where: { id },
      data,
      include: latestVersion,
    });
    return view(updated);
  }

  async remove(userId: string, id: string): Promise<void> {
    await this.load(userId, id);
    await this.prisma.post.delete({ where: { id } });
  }

  async listVersions(userId: string, id: string): Promise<PostVersion[]> {
    await this.load(userId, id);
    return this.prisma.postVersion.findMany({
      where: { postId: id },
      orderBy: { number: 'desc' },
    });
  }

  /** Restoring never rewrites history: it appends a new RESTORED version. */
  async restoreVersion(userId: string, id: string, versionId: string): Promise<PostView> {
    const post = await this.load(userId, id);
    if (!isEditable(post.status)) {
      throw new ConflictException(
        `A ${post.status} post cannot be edited. Move it back to DRAFT first.`,
      );
    }
    const target = await this.prisma.postVersion.findFirst({
      where: { id: versionId, postId: id },
    });
    if (!target) throw new NotFoundException('Version not found.');
    const current = post.versions[0]!;
    const updated = await this.prisma.post.update({
      where: { id },
      data: {
        ...(post.status === 'READY' ? { status: 'DRAFT' as const } : {}),
        versions: {
          create: {
            number: current.number + 1,
            content: target.content,
            source: 'RESTORED',
            parentVersionId: target.id,
          },
        },
      },
      include: latestVersion,
    });
    return view(updated);
  }
}
