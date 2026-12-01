import { createHash, randomUUID } from 'node:crypto';

export interface StoredPost {
  id: string;
  status: 'PUBLISHED';
  content: string;
  callbackUrl: string | null;
  idempotencyKey: string;
  createdAt: string;
}

export type PublishResult =
  | { kind: 'created'; post: StoredPost }
  | { kind: 'replay'; post: StoredPost }
  | { kind: 'conflict' };

interface IdempotencyRecord {
  payloadHash: string;
  postId: string;
}

function hashPayload(content: string, callbackUrl: string | null): string {
  return createHash('sha256').update(JSON.stringify({ content, callbackUrl })).digest('hex');
}

/**
 * In-memory state for the mock platform. Restarting the server clears every
 * post and idempotency key; that is intentional for a deterministic test
 * tool and is documented in docs/mock-platform.md.
 */
export class MockPlatformStore {
  private readonly posts = new Map<string, StoredPost>();
  private readonly idempotencyKeys = new Map<string, IdempotencyRecord>();

  /**
   * Publishes a post under an idempotency key, mirroring how real platforms
   * deduplicate retries: the same key with the same payload replays the
   * original result, and the same key with a different payload conflicts.
   */
  publish(input: {
    content: string;
    callbackUrl: string | null;
    idempotencyKey: string;
  }): PublishResult {
    const payloadHash = hashPayload(input.content, input.callbackUrl);
    const existing = this.idempotencyKeys.get(input.idempotencyKey);
    if (existing) {
      if (existing.payloadHash !== payloadHash) {
        return { kind: 'conflict' };
      }
      const post = this.posts.get(existing.postId);
      if (!post) {
        return { kind: 'conflict' };
      }
      return { kind: 'replay', post };
    }

    const post: StoredPost = {
      id: `mp_${randomUUID()}`,
      status: 'PUBLISHED',
      content: input.content,
      callbackUrl: input.callbackUrl,
      idempotencyKey: input.idempotencyKey,
      createdAt: new Date().toISOString(),
    };
    this.posts.set(post.id, post);
    this.idempotencyKeys.set(input.idempotencyKey, {
      payloadHash,
      postId: post.id,
    });
    return { kind: 'created', post };
  }

  getPost(id: string): StoredPost | undefined {
    return this.posts.get(id);
  }

  reset(): void {
    this.posts.clear();
    this.idempotencyKeys.clear();
  }
}
