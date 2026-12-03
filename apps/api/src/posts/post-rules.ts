import { BadRequestException, ConflictException } from '@nestjs/common';
import { Platform, PostStatus } from '@prisma/client';

/** Character limits used when a post is marked READY or SCHEDULED. */
export const PLATFORM_CHAR_LIMITS: Record<Platform, number> = {
  X: 280,
  LINKEDIN: 3000,
  FACEBOOK: 63206,
  INSTAGRAM: 2200,
  TELEGRAM: 4096,
};

/** Hard cap on stored content, whatever the platforms. */
export const MAX_CONTENT_LENGTH = 63206;

const TRANSITIONS: Record<PostStatus, PostStatus[]> = {
  DRAFT: ['READY', 'ARCHIVED'],
  // READY can go straight to SCHEDULED (no approval) or be sent for approval.
  READY: ['DRAFT', 'PENDING_APPROVAL', 'SCHEDULED', 'ARCHIVED'],
  // Approve, or send it back: to READY (withdraw) or DRAFT (changes needed).
  PENDING_APPROVAL: ['APPROVED', 'READY', 'DRAFT'],
  APPROVED: ['SCHEDULED', 'DRAFT', 'ARCHIVED'],
  // SCHEDULED -> SCHEDULED is a reschedule (new scheduledAt) and is only
  // allowed while nothing has been handed to a publisher yet; see changeStatus.
  SCHEDULED: ['DRAFT', 'READY', 'SCHEDULED', 'ARCHIVED'],
  ARCHIVED: ['DRAFT'],
};

export function canTransition(from: PostStatus, to: PostStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/** Only DRAFT and READY posts can be edited. Editing a READY post sends it back to DRAFT. */
export function isEditable(status: PostStatus): boolean {
  return status === 'DRAFT' || status === 'READY';
}

export function assertTransition(from: PostStatus, to: PostStatus): void {
  if (!canTransition(from, to)) {
    throw new ConflictException(`Cannot move a post from ${from} to ${to}.`);
  }
}

/**
 * Rules that must hold before a post can leave DRAFT: non-empty content,
 * at least one target platform, content within every platform's limit, and
 * for SCHEDULED a future time.
 */
export function assertPublishable(
  status: PostStatus,
  content: string,
  platforms: Platform[],
  scheduledAt: Date | null,
  now: Date = new Date(),
): void {
  const checked: PostStatus[] = ['READY', 'PENDING_APPROVAL', 'APPROVED', 'SCHEDULED'];
  if (!checked.includes(status)) return;
  const problems: string[] = [];
  if (content.trim().length === 0) problems.push('content must not be empty');
  if (platforms.length === 0) problems.push('at least one target platform is required');
  for (const platform of platforms) {
    if (content.length > PLATFORM_CHAR_LIMITS[platform]) {
      problems.push(
        `content exceeds the ${PLATFORM_CHAR_LIMITS[platform]} character limit for ${platform}`,
      );
    }
  }
  if (status === 'SCHEDULED') {
    if (!scheduledAt) problems.push('scheduledAt is required');
    else if (scheduledAt.getTime() <= now.getTime())
      problems.push('scheduledAt must be in the future');
  }
  if (problems.length > 0) throw new BadRequestException(problems);
}
