import { ConflictException, NotFoundException } from '@nestjs/common';
import { MigrationJobsService } from './migration-jobs.service';
import type { Caller } from './api-auth.guard';

const caller: Caller = { kind: 'service' };

function setup(count: number, job: unknown) {
  const tx = {
    migrationJob: {
      updateMany: jest.fn().mockResolvedValue({ count }),
      findFirst: jest.fn().mockResolvedValue(job),
    },
    executionLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = { $transaction: jest.fn((fn: (value: typeof tx) => unknown) => fn(tx)) };
  return { tx, service: new MigrationJobsService({} as never, prisma as never) };
}

it('atomically cancels and records a single audit log', async () => {
  const { service, tx } = setup(1, { status: 'CANCELLED' });
  await expect(service.cancel(caller, 'job')).resolves.toEqual({ id: 'job', status: 'CANCELLED' });
  expect(tx.executionLog.create).toHaveBeenCalledTimes(1);
  expect(tx.migrationJob.updateMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: {
        id: 'job',
        repository: {},
        status: { in: ['QUEUED', 'IN_PROGRESS'] },
        publicationPending: false,
      },
    }),
  );
});

it('does not write another audit log when cancellation is repeated', async () => {
  const { service, tx } = setup(0, { status: 'CANCELLED' });
  await service.cancel(caller, 'job');
  expect(tx.executionLog.create).not.toHaveBeenCalled();
});

it('refuses cancellation once publication has won the transition', async () => {
  const { service } = setup(0, { status: 'PUBLISHING' });
  await expect(service.cancel(caller, 'job')).rejects.toBeInstanceOf(ConflictException);
});

it('scopes both the write and read to authorized GitHub repository ids', async () => {
  const { service, tx } = setup(0, null);
  const user = {
    kind: 'user',
    repositories: new Map([[42n, { githubRepoId: 42n, canManageJobs: true }]]),
  } as Caller;
  await expect(service.cancel(user, 'job')).rejects.toBeInstanceOf(NotFoundException);
  expect(tx.migrationJob.findFirst).toHaveBeenCalledWith({
    where: { id: 'job', repository: { githubRepoId: { in: [42n] } } },
  });
  expect(tx.migrationJob.updateMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({ repository: { githubRepoId: { in: [42n] } } }) as unknown,
    }),
  );
  expect(tx.executionLog.create).not.toHaveBeenCalled();
});

it('does not authorize a repository reader to cancel', async () => {
  const { service, tx } = setup(0, null);
  const user = {
    kind: 'user',
    repositories: new Map([[42n, { githubRepoId: 42n, canManageJobs: false }]]),
  } as Caller;
  await expect(service.cancel(user, 'job')).rejects.toBeInstanceOf(NotFoundException);
  expect(tx.migrationJob.updateMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({ repository: { githubRepoId: { in: [] } } }) as unknown,
    }),
  );
});
