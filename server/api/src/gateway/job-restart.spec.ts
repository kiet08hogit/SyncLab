import { ConflictException, NotFoundException } from '@nestjs/common';
import { MigrationJobsService } from './migration-jobs.service';
import type { Caller } from './api-auth.guard';

const writer = {
  kind: 'user',
  repositories: new Map([[42n, { githubRepoId: 42n, canManageJobs: true }]]),
} as Caller;
function setup(job: unknown, count = 1) {
  const tx = {
    migrationJob: {
      findFirst: jest.fn().mockResolvedValue(job),
      updateMany: jest.fn().mockResolvedValue({ count }),
      findFirstOrThrow: jest.fn().mockResolvedValue({ status: 'QUEUED' }),
    },
    executionLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const queue = { add: jest.fn().mockResolvedValue({}) };
  const prisma = {
    $transaction: jest.fn((run: (value: typeof tx) => unknown) => run(tx)),
    migrationJob: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    executionLog: { create: jest.fn().mockResolvedValue({}) },
  };
  return { service: new MigrationJobsService(queue as never, prisma as never), tx, queue, prisma };
}
it.each(['dependency', 'api_change'])(
  'manually restarts a cancelled %s job and preserves its cleanup token',
  async (kind) => {
    const { service, tx, queue, prisma } = setup({
      kind,
      status: 'CANCELLED',
      runToken: 'previous-token',
      publicationPending: false,
      repository: { fullName: 'acme/web' },
    });
    await expect(service.restart(writer, 'job')).resolves.toEqual({
      id: 'job',
      status: 'QUEUED',
      queued: true,
    });
    expect(tx.migrationJob.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'job',
        repository: { githubRepoId: { in: [42n] } },
        status: 'CANCELLED',
        publicationPending: false,
      },
      data: { status: 'QUEUED', errorMessage: null, restartToken: expect.any(String) as string },
    });
    expect(tx.executionLog.create).not.toHaveBeenCalled();
    expect(queue.add).toHaveBeenCalledTimes(1);
    expect(prisma.executionLog.create).toHaveBeenCalledWith({
      data: {
        jobId: 'job',
        step: 'RESTARTED',
        output: 'Migration manually restarted. Earlier attempts remain in this history.',
      },
    });
    expect(queue.add.mock.invocationCallOrder[0]).toBeLessThan(
      prisma.executionLog.create.mock.invocationCallOrder[0],
    );
  },
);
it('does not enqueue twice after another request wins the restart', async () => {
  const { service, queue, tx, prisma } = setup({ status: 'CANCELLED', repository: {} }, 0);
  await expect(service.restart(writer, 'job')).resolves.toMatchObject({
    queued: false,
    status: 'QUEUED',
  });
  expect(queue.add).not.toHaveBeenCalled();
  expect(tx.executionLog.create).not.toHaveBeenCalled();
  expect(prisma.executionLog.create).not.toHaveBeenCalled();
});
it('does not restart an existing active job', async () => {
  const { service, queue } = setup({ status: 'IN_PROGRESS' });
  await expect(service.restart(writer, 'job')).resolves.toMatchObject({
    status: 'IN_PROGRESS',
    queued: false,
  });
  expect(queue.add).not.toHaveBeenCalled();
});
it('refuses publication-pending and finished jobs', async () => {
  const { service } = setup({ status: 'CANCELLED', publicationPending: true });
  await expect(service.restart(writer, 'job')).rejects.toBeInstanceOf(ConflictException);
});
it('filters repository readers out before reading or writing', async () => {
  const { service, tx, queue } = setup(null);
  const reader = {
    kind: 'user',
    repositories: new Map([[42n, { githubRepoId: 42n, canManageJobs: false }]]),
  } as Caller;
  await expect(service.restart(reader, 'job')).rejects.toBeInstanceOf(NotFoundException);
  expect(tx.migrationJob.findFirst).toHaveBeenCalledWith({
    where: { id: 'job', repository: { githubRepoId: { in: [] } } },
    include: { repository: true },
  });
  expect(queue.add).not.toHaveBeenCalled();
});
it('restores cancellation if the restart cannot be queued', async () => {
  const { service, queue, prisma } = setup({
    status: 'CANCELLED',
    repository: { fullName: 'acme/web' },
  });
  queue.add.mockRejectedValue(new Error('Redis down'));
  await expect(service.restart(writer, 'job')).rejects.toThrow('Redis down');
  expect(prisma.migrationJob.updateMany).toHaveBeenCalledWith({
    where: { id: 'job', status: 'QUEUED', restartToken: expect.any(String) as string },
    data: { status: 'CANCELLED', errorMessage: 'Could not queue restart. Try again.' },
  });
  expect(prisma.executionLog.create).not.toHaveBeenCalled();
});

it('does not let a failed earlier enqueue cancel a newer restart', async () => {
  const row = {
    status: 'CANCELLED',
    publicationPending: false,
    runToken: 'old-attempt',
    restartToken: null as string | null,
    repository: { fullName: 'acme/web' },
  };
  type Write = { where: { status?: string; restartToken?: string }; data: Partial<typeof row> };
  const updateMany = jest.fn((args: Write) => {
    if (
      args.where.status !== row.status ||
      (args.where.restartToken !== undefined && args.where.restartToken !== row.restartToken)
    )
      return Promise.resolve({ count: 0 });
    Object.assign(row, args.data);
    return Promise.resolve({ count: 1 });
  });
  const tx = {
    migrationJob: { findFirst: jest.fn(() => Promise.resolve({ ...row })), updateMany },
    executionLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    $transaction: (run: (value: typeof tx) => unknown) => run(tx),
    migrationJob: { updateMany },
    executionLog: { create: jest.fn().mockResolvedValue({}) },
  };
  let rejectFirst: (error: Error) => void = () => {};
  let signalEntered: () => void = () => {};
  const entered = new Promise<void>((resolve) => {
    signalEntered = resolve;
  });
  const firstQueue = new Promise<void>((_resolve, reject) => {
    rejectFirst = reject;
  });
  const queue = { add: jest.fn().mockResolvedValue({}) };
  queue.add.mockImplementationOnce(() => {
    signalEntered();
    return firstQueue;
  });
  const service = new MigrationJobsService(queue as never, prisma as never);
  const first = service.restart(writer, 'job');
  const firstResult = expect(first).rejects.toThrow('first queue failed');
  await entered;
  const firstToken = row.restartToken;
  row.status = 'CANCELLED';
  await service.restart(writer, 'job');
  expect(row.restartToken).not.toBe(firstToken);
  rejectFirst(new Error('first queue failed'));
  await firstResult;
  expect(row.status).toBe('QUEUED');
  expect(row.runToken).toBe('old-attempt');
  expect(tx.executionLog.create).not.toHaveBeenCalled();
  expect(prisma.executionLog.create).toHaveBeenCalledTimes(1);
});
