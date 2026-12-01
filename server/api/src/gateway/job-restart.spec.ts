import { ConflictException, HttpException, Logger, NotFoundException } from '@nestjs/common';
import { MigrationJobsService } from './migration-jobs.service';
import type { Caller } from './api-auth.guard';

const STATUSES = ['QUEUED', 'IN_PROGRESS', 'PUBLISHING', 'CANCELLED', 'FAILED', 'COMPLETED'];

/** Applies the restart insert the way the database would: an unfenced statement still writes. */
function applyOwnedRestartLog(
  row: { status: string; restartToken: string | null },
  logs: string[],
  strings: readonly string[],
  values: unknown[],
): number {
  const sql = strings.join(' ');
  if (!sql.includes('INSERT INTO execution_logs')) return 0;
  const checksStatus = sql.includes('status');
  const checksToken = sql.includes('restart_token');
  const boundStatuses = STATUSES.filter((status) => values.includes(status));
  const statusOk = !checksStatus
    ? true
    : boundStatuses.length > 0
      ? boundStatuses.includes(row.status)
      : new RegExp(`status\\s*=\\s*'${row.status}'`).test(sql);
  const tokenOk = !checksToken
    ? true
    : row.restartToken !== null &&
      (values.includes(row.restartToken) || sql.includes(row.restartToken));
  if (!statusOk || !tokenOk) return 0;
  const step = values.find((value) => value === 'RESTARTED');
  logs.push(typeof step === 'string' ? step : 'LOG');
  return 1;
}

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
    $executeRaw: jest.fn().mockResolvedValue(1),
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
    expect(prisma.executionLog.create).not.toHaveBeenCalled();
    expect(queue.add).toHaveBeenCalledTimes(1);
    const statement = prisma.$executeRaw.mock.calls[0] as [readonly string[], ...unknown[]];
    const values = statement.slice(1);
    expect(statement[0].join(' ')).toContain('INSERT INTO execution_logs');
    expect(values).toEqual(
      expect.arrayContaining([
        'RESTARTED',
        'QUEUED',
        'IN_PROGRESS',
        'PUBLISHING',
        'Migration manually restarted. Earlier attempts remain in this history.',
        'job',
      ]),
    );
    const updateCalls = tx.migrationJob.updateMany.mock.calls as Array<
      [{ data: { restartToken: string } }]
    >;
    const restartToken = updateCalls[0][0].data.restartToken;
    expect(values).toContain(restartToken);
    expect(queue.add.mock.invocationCallOrder[0]).toBeLessThan(
      prisma.$executeRaw.mock.invocationCallOrder[0],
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
  expect(prisma.$executeRaw).not.toHaveBeenCalled();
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
  let thrown: unknown;
  try {
    await service.restart(writer, 'job');
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(HttpException);
  const error = thrown as HttpException;
  expect(error.getResponse()).toBe('Could not queue restart. Try again.');
  expect(JSON.stringify(error.getResponse())).not.toContain('Redis');
  expect(prisma.migrationJob.updateMany).toHaveBeenCalledWith({
    where: { id: 'job', status: 'QUEUED', restartToken: expect.any(String) as string },
    data: { status: 'CANCELLED', errorMessage: 'Could not queue restart. Try again.' },
  });
  expect(prisma.executionLog.create).not.toHaveBeenCalled();
  expect(prisma.$executeRaw).not.toHaveBeenCalled();
});

function trackedRestart() {
  const row = {
    status: 'CANCELLED',
    publicationPending: false,
    restartToken: null as string | null,
    repository: { fullName: 'acme/web' },
  };
  const logs: string[] = [];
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
    migrationJob: {
      findFirst: jest.fn(() => Promise.resolve({ ...row })),
      updateMany,
      findFirstOrThrow: jest.fn(() => Promise.resolve({ ...row })),
    },
    executionLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    $transaction: (run: (value: typeof tx) => unknown) => run(tx),
    migrationJob: { updateMany },
    executionLog: { create: jest.fn().mockResolvedValue({}) },
    $executeRaw: jest.fn((strings: readonly string[], ...values: unknown[]) =>
      applyOwnedRestartLog(row, logs, strings, values),
    ),
  };
  const queue = { add: jest.fn().mockResolvedValue({}) };
  return {
    row,
    logs,
    tx,
    queue,
    service: new MigrationJobsService(queue as never, prisma as never),
  };
}

it('records the restart only while this token still owns the queued job', async () => {
  const { service, logs } = trackedRestart();
  await expect(service.restart(writer, 'job')).resolves.toEqual({
    id: 'job',
    status: 'QUEUED',
    queued: true,
  });
  expect(logs).toEqual(['RESTARTED']);
});

it.each(['IN_PROGRESS', 'PUBLISHING'])(
  'records the restart when this token is already claimed as %s',
  async (status) => {
    const { service, queue, row, logs } = trackedRestart();
    queue.add.mockImplementation(() => {
      row.status = status;
    });
    await expect(service.restart(writer, 'job')).resolves.toMatchObject({ queued: true });
    expect(row.status).toBe(status);
    expect(logs).toEqual(['RESTARTED']);
  },
);

it('does not record a restart when cancellation wins during enqueue', async () => {
  const { service, queue, row, logs } = trackedRestart();
  queue.add.mockImplementation(() => {
    row.status = 'CANCELLED';
  });
  await expect(service.restart(writer, 'job')).resolves.toEqual({
    id: 'job',
    status: 'QUEUED',
    queued: true,
  });
  expect(row.status).toBe('CANCELLED');
  expect(logs).toEqual([]);
});

it('does not record a restart after a newer token owns the queued job', async () => {
  const { service, queue, row, logs } = trackedRestart();
  queue.add.mockImplementation(() => {
    row.restartToken = 'replacement-token';
  });
  await expect(service.restart(writer, 'job')).resolves.toMatchObject({ queued: true });
  expect(logs).toEqual([]);
});

it('returns the queued restart when the audit row cannot be written', async () => {
  const { service, prisma } = setup({
    status: 'CANCELLED',
    publicationPending: false,
    repository: { fullName: 'acme/web' },
  });
  prisma.$executeRaw.mockRejectedValue(new Error('db down'));
  const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  try {
    await expect(service.restart(writer, 'job')).resolves.toEqual({
      id: 'job',
      status: 'QUEUED',
      queued: true,
    });
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('Could not record restart for job job'),
    );
  } finally {
    error.mockRestore();
  }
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
  const logs: string[] = [];
  const prisma = {
    $transaction: (run: (value: typeof tx) => unknown) => run(tx),
    migrationJob: { updateMany },
    executionLog: { create: jest.fn().mockResolvedValue({}) },
    $executeRaw: jest.fn((strings: readonly string[], ...values: unknown[]) =>
      applyOwnedRestartLog(row, logs, strings, values),
    ),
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
  const firstResult = expect(first).rejects.toThrow('Could not queue restart. Try again.');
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
  expect(prisma.executionLog.create).not.toHaveBeenCalled();
  expect(logs).toEqual(['RESTARTED']);
});
