import { Delivery, PublishAttempt } from '@prisma/client';

export interface DeliveryView {
  id: string;
  postId: string;
  postVersionId: string;
  platform: Delivery['platform'];
  state: Delivery['state'];
  remoteId: string | null;
  attemptCount: number;
  nextRetryAt: Date | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export function deliveryView(delivery: Delivery & { _count?: { attempts: number } }): DeliveryView {
  return {
    id: delivery.id,
    postId: delivery.postId,
    postVersionId: delivery.postVersionId,
    platform: delivery.platform,
    state: delivery.state,
    remoteId: delivery.remoteId,
    attemptCount: delivery._count?.attempts ?? 0,
    nextRetryAt: delivery.nextRetryAt,
    lastError: delivery.lastError,
    createdAt: delivery.createdAt,
    updatedAt: delivery.updatedAt,
  };
}

export interface PublishResultView {
  postId: string;
  postVersionId: string;
  deliveries: DeliveryView[];
}

export interface DeliveryDetailView extends DeliveryView {
  attempts: PublishAttempt[];
}
