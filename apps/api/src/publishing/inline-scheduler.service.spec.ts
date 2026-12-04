import { jest } from '@jest/globals';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service.js';
import { DeliveryExecutor } from './delivery-executor.service.js';
import { DeliverySweepService } from './delivery-sweep.service.js';
import { InlineSchedulerService } from './inline-scheduler.service.js';

/** Builds the service over fakes: no PostgreSQL, no Redis, no HTTP. */
function build(options: { enabled?: string; due?: string[] } = {}) {
  const findMany = jest.fn().mockResolvedValue((options.due ?? []).map((id) => ({ id })));
  const claimAndRun = jest.fn().mockResolvedValue({ id: 'view' });
  const sweepDatabase = jest.fn().mockResolvedValue({ scheduledDeliveries: 1, recovered: 0 });

  const prisma = { delivery: { findMany } } as unknown as PrismaService;
  const executor = {
    claimAndRun,
    leaseSeconds: 120,
    maxAttempts: 5,
  } as unknown as DeliveryExecutor;
  const sweep = { sweepDatabase } as unknown as DeliverySweepService;
  const config = {
    get: (key: string) =>
      key === 'INLINE_SCHEDULER'
        ? options.enabled
        : key === 'INLINE_SCHEDULER_INTERVAL_MS'
          ? 60000
          : undefined,
  } as unknown as ConfigService;

  const service = new InlineSchedulerService(prisma, executor, sweep, config);
  return { service, findMany, claimAndRun, sweepDatabase };
}

describe('inline scheduler', () => {
  it('does nothing while it is switched off', async () => {
    const { service, findMany, sweepDatabase } = build({ due: ['a'] });

    const report = await service.tick(new Date('2026-12-05T10:00:00Z'));

    expect(report).toEqual({ scheduledDeliveries: 0, recovered: 0, ran: 0 });
    expect(sweepDatabase).not.toHaveBeenCalled();
    expect(findMany).not.toHaveBeenCalled();
    service.onModuleDestroy();
  });

  it('sweeps the database, then runs every due delivery through the shared executor', async () => {
    const now = new Date('2026-12-05T10:00:00Z');
    const { service, findMany, claimAndRun, sweepDatabase } = build({
      enabled: '1',
      due: ['d1', 'd2'],
    });

    const report = await service.tick(now);

    expect(sweepDatabase).toHaveBeenCalledWith(now);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          state: { in: ['PENDING', 'RETRY_WAITING'] },
          OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }],
        },
      }),
    );
    expect(claimAndRun).toHaveBeenCalledTimes(2);
    // respectSchedule is what stops a delivery from publishing early.
    expect(claimAndRun).toHaveBeenCalledWith('d1', ['PENDING', 'RETRY_WAITING'], {
      respectSchedule: true,
    });
    expect(report).toEqual({ scheduledDeliveries: 1, recovered: 0, ran: 2 });
    service.onModuleDestroy();
  });

  it('keeps going when one delivery throws', async () => {
    const { service, claimAndRun } = build({ enabled: '1', due: ['bad', 'good'] });
    claimAndRun.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce({ id: 'view' });

    const report = await service.tick();

    expect(claimAndRun).toHaveBeenCalledTimes(2);
    expect(report.ran).toBe(1);
    service.onModuleDestroy();
  });

  it('skips a delivery another process already claimed', async () => {
    const { service, claimAndRun } = build({ enabled: '1', due: ['d1'] });
    claimAndRun.mockResolvedValueOnce(null);

    const report = await service.tick();

    expect(report.ran).toBe(0);
    service.onModuleDestroy();
  });

  it('ignores a tick that arrives while one is still running', async () => {
    const { service, sweepDatabase } = build({ enabled: '1', due: [] });
    let release: (value: { scheduledDeliveries: number; recovered: number }) => void = () => {};
    sweepDatabase.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );

    const first = service.tick();
    const second = await service.tick();
    release({ scheduledDeliveries: 0, recovered: 0 });
    await first;

    expect(second).toEqual({ scheduledDeliveries: 0, recovered: 0, ran: 0 });
    expect(sweepDatabase).toHaveBeenCalledTimes(1);
    service.onModuleDestroy();
  });
});
