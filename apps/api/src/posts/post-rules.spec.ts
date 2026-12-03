import { BadRequestException, ConflictException } from '@nestjs/common';
import { PostStatus } from '@prisma/client';
import { assertPublishable, assertTransition, canTransition, isEditable } from './post-rules.js';

const future = new Date(Date.now() + 3_600_000);

describe('post status transitions', () => {
  it('allows the documented moves', () => {
    expect(canTransition('DRAFT', 'READY')).toBe(true);
    expect(canTransition('READY', 'SCHEDULED')).toBe(true);
    expect(canTransition('SCHEDULED', 'DRAFT')).toBe(true);
    expect(canTransition('SCHEDULED', 'SCHEDULED')).toBe(true);
    expect(canTransition('ARCHIVED', 'DRAFT')).toBe(true);
  });

  it('rejects skipping review and leaving the archive sideways', () => {
    expect(canTransition('DRAFT', 'SCHEDULED')).toBe(false);
    expect(canTransition('ARCHIVED', 'READY')).toBe(false);
    expect(() => assertTransition('DRAFT', 'SCHEDULED')).toThrow(ConflictException);
  });

  it('only DRAFT and READY are editable', () => {
    const editable = (
      ['DRAFT', 'READY', 'PENDING_APPROVAL', 'APPROVED', 'SCHEDULED', 'ARCHIVED'] as PostStatus[]
    ).filter(isEditable);
    expect(editable).toEqual(['DRAFT', 'READY']);
  });

  it('walks the approval round', () => {
    expect(canTransition('READY', 'PENDING_APPROVAL')).toBe(true);
    expect(canTransition('PENDING_APPROVAL', 'APPROVED')).toBe(true);
    expect(canTransition('APPROVED', 'SCHEDULED')).toBe(true);
    // Withdraw, or send it back for changes.
    expect(canTransition('PENDING_APPROVAL', 'READY')).toBe(true);
    expect(canTransition('PENDING_APPROVAL', 'DRAFT')).toBe(true);
    // No shortcuts: a draft cannot ask for approval and approval cannot be skipped.
    expect(canTransition('DRAFT', 'PENDING_APPROVAL')).toBe(false);
    expect(canTransition('READY', 'APPROVED')).toBe(false);
    expect(canTransition('PENDING_APPROVAL', 'SCHEDULED')).toBe(false);
  });
});

describe('assertPublishable', () => {
  it('does not check drafts or archived posts', () => {
    expect(() => assertPublishable('DRAFT', '', [], null)).not.toThrow();
    expect(() => assertPublishable('ARCHIVED', '', [], null)).not.toThrow();
  });

  it('requires content and a platform for READY', () => {
    expect(() => assertPublishable('READY', '  ', ['X'], null)).toThrow(BadRequestException);
    expect(() => assertPublishable('READY', 'hello', [], null)).toThrow(BadRequestException);
    expect(() => assertPublishable('READY', 'hello', ['X'], null)).not.toThrow();
  });

  it('enforces the per-platform character limit', () => {
    const long = 'a'.repeat(281);
    expect(() => assertPublishable('READY', long, ['X'], null)).toThrow(BadRequestException);
    expect(() => assertPublishable('READY', long, ['LINKEDIN'], null)).not.toThrow();
    // Counts with the strictest of the selected platforms.
    expect(() => assertPublishable('READY', long, ['LINKEDIN', 'X'], null)).toThrow(
      BadRequestException,
    );
  });

  it('checks content before a post asks for approval or is approved', () => {
    expect(() => assertPublishable('PENDING_APPROVAL', '', ['X'], null)).toThrow(
      BadRequestException,
    );
    expect(() => assertPublishable('APPROVED', 'hi', [], null)).toThrow(BadRequestException);
    expect(() => assertPublishable('APPROVED', 'hi', ['X'], null)).not.toThrow();
  });

  it('requires a future scheduledAt for SCHEDULED', () => {
    expect(() => assertPublishable('SCHEDULED', 'hi', ['X'], null)).toThrow(BadRequestException);
    expect(() => assertPublishable('SCHEDULED', 'hi', ['X'], new Date(Date.now() - 1000))).toThrow(
      BadRequestException,
    );
    expect(() => assertPublishable('SCHEDULED', 'hi', ['X'], future)).not.toThrow();
  });
});
