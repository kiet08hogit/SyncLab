import { JobStatus } from '../common/constants';
import { claimMigrationJob } from './claim-job';

function mockPrisma(
  locked: Array<{ status: string; pull_request_url: string | null }>,
  record?: unknown,
) {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue(locked),
    migrationJob: {
      update: jest.fn().mockResolvedValue(undefined),
      findUniqueOrThrow: jest.fn().mockResolvedValue(record),
    },
  };

  return {
    prisma: {
      $transaction: jest.fn((fn: (client: typeof tx) => unknown) => Promise.resolve(fn(tx))),
    } as never,
    tx,
  };
}

describe('claimMigrationJob', () => {
  it('skips a job that already completed so a retry cannot open a second PR', async () => {
    const { prisma, tx } = mockPrisma([
      { status: JobStatus.COMPLETED, pull_request_url: 'https://github.com/acme/widgets/pull/1' },
    ]);

    await expect(claimMigrationJob(prisma, 'job-1')).resolves.toEqual({
      kind: 'skipped',
      pullRequestUrl: 'https://github.com/acme/widgets/pull/1',
    });
    expect(tx.migrationJob.update).not.toHaveBeenCalled();
  });

  it.each([JobStatus.CANCELLED])('does not reclaim a %s job', async (status) => {
    const { prisma, tx } = mockPrisma([{ status, pull_request_url: null }]);
    await expect(claimMigrationJob(prisma, 'job-1')).resolves.toEqual({
      kind: 'skipped',
      pullRequestUrl: null,
    });
    expect(tx.migrationJob.update).not.toHaveBeenCalled();
  });

  it('locks a queued job and marks it in progress', async () => {
    const record = {
      id: 'job-1',
      status: JobStatus.IN_PROGRESS,
      repository: { fullName: 'acme/widgets' },
    };
    const { prisma, tx } = mockPrisma(
      [{ status: JobStatus.QUEUED, pull_request_url: null }],
      record,
    );

    await expect(claimMigrationJob(prisma, 'job-1')).resolves.toEqual({
      kind: 'claimed',
      record,
    });
    expect(tx.migrationJob.update).toHaveBeenCalledWith({
      where: { id: 'job-1' },
      data: {
        status: JobStatus.IN_PROGRESS,
        errorMessage: null,
        runToken: expect.any(String) as string,
        attemptsStarted: { increment: 1 },
      },
    });
  });

  it('recovers a publishing job without reopening cancellation', async () => {
    const { prisma, tx } = mockPrisma([{ status: JobStatus.PUBLISHING, pull_request_url: null }], {
      status: JobStatus.PUBLISHING,
    });
    await expect(claimMigrationJob(prisma, 'job-1')).resolves.toMatchObject({ kind: 'claimed' });
    expect(tx.migrationJob.update).toHaveBeenCalledWith({
      where: { id: 'job-1' },
      data: {
        status: JobStatus.PUBLISHING,
        errorMessage: null,
        runToken: expect.any(String) as string,
        attemptsStarted: { increment: 1 },
      },
    });
  });

  it('throws when the row disappeared between dequeue and claim', async () => {
    const { prisma } = mockPrisma([]);

    await expect(claimMigrationJob(prisma, 'missing')).rejects.toThrow(
      'MigrationJob missing no longer exists',
    );
  });
});

it('rotates ownership on the session that holds the advisory lock', async () => {
  let token = '';
  const connection = {
    query: jest.fn((_sql: string, values: string[]) => {
      token = values[1];
      return Promise.resolve({ rowCount: 1, rows: [{ run_token: token }] });
    }),
  };
  const prisma = {
    migrationJob: {
      findUniqueOrThrow: jest.fn(() => Promise.resolve({ runToken: token, status: 'IN_PROGRESS' })),
    },
    $transaction: jest.fn(),
  };
  await expect(
    claimMigrationJob(prisma as never, 'job-1', connection as never),
  ).resolves.toMatchObject({ kind: 'claimed' });
  expect(connection.query).toHaveBeenCalledTimes(1);
  expect(prisma.$transaction).not.toHaveBeenCalled();
  expect(token).toMatch(/^[0-9a-f-]{36}$/);
});

it('does not read or claim a record when the lock-holding session has terminated', async () => {
  const connection = { query: jest.fn().mockRejectedValue(new Error('Connection terminated')) };
  const prisma = { migrationJob: { findUniqueOrThrow: jest.fn() } };
  await expect(claimMigrationJob(prisma as never, 'job-1', connection as never)).rejects.toThrow(
    'Connection terminated',
  );
  expect(prisma.migrationJob.findUniqueOrThrow).not.toHaveBeenCalled();
});
