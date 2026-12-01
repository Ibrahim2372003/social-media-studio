import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Page, pageArgs } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreateCampaignDto, ListCampaignsQuery, UpdateCampaignDto } from './dto.js';

/** Every query is scoped to the owner id taken from the access token. */
@Injectable()
export class CampaignsService {
  constructor(private readonly prisma: PrismaService) {}

  create(userId: string, dto: CreateCampaignDto) {
    return this.prisma.campaign.create({ data: { ...dto, userId } });
  }

  async list(userId: string, q: ListCampaignsQuery): Promise<Page<unknown>> {
    const where: Prisma.CampaignWhereInput = {
      userId,
      ...(q.status ? { status: q.status } : {}),
      ...(q.q ? { name: { contains: q.q, mode: 'insensitive' } } : {}),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.campaign.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        include: { _count: { select: { posts: true } } },
        ...pageArgs(q),
      }),
      this.prisma.campaign.count({ where }),
    ]);
    return { items, page: q.page, pageSize: q.pageSize, total };
  }

  async get(userId: string, id: string) {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id, userId },
      include: { _count: { select: { posts: true } } },
    });
    if (!campaign) throw new NotFoundException('Campaign not found.');
    return campaign;
  }

  async update(userId: string, id: string, dto: UpdateCampaignDto) {
    await this.get(userId, id);
    return this.prisma.campaign.update({ where: { id }, data: dto });
  }

  /** Posts are kept; they simply lose their campaign. */
  async remove(userId: string, id: string): Promise<void> {
    await this.get(userId, id);
    await this.prisma.campaign.delete({ where: { id } });
  }
}
