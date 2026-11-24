import { claimMigrationJob, ClaimAttemptError } from './claim-job';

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

it('does not claim a record when the lock-holding session has terminated', async () => {
  const connection = { query: jest.fn().mockRejectedValue(new Error('Connection terminated')) };
  const prisma = {
    migrationJob: {
      findUnique: jest.fn().mockRejectedValue(new Error('database unavailable')),
      findUniqueOrThrow: jest.fn(),
    },
  };
  try {
    await claimMigrationJob(prisma as never, 'job-1', connection as never);
    throw new Error('expected a claim error');
  } catch (error) {
    expect(error).toBeInstanceOf(ClaimAttemptError);
    expect(error).toMatchObject({ publicationUncertain: false, message: 'Connection terminated' });
  }
  expect(prisma.migrationJob.findUniqueOrThrow).not.toHaveBeenCalled();
});

it.each([
  ['not pending', false, false],
  ['already pending', true, true],
])(
  'treats a lost claim response as publication-uncertain only when the committed row is %s',
  async (_label, publicationPending, publicationUncertain) => {
    let token = '';
    const connection = {
      query: jest.fn((_sql: string, values: string[]) => {
        token = values[1];
        return Promise.reject(new Error('Connection terminated'));
      }),
    };
    const prisma = {
      migrationJob: {
        findUnique: jest.fn(() => Promise.resolve({ runToken: token, publicationPending })),
      },
    };
    try {
      await claimMigrationJob(prisma as never, 'job-1', connection as never);
      throw new Error('expected a claim error');
    } catch (error) {
      expect(error).toBeInstanceOf(ClaimAttemptError);
      expect(error).toMatchObject({ runToken: token, publicationUncertain });
    }
  },
);

it('does not treat another owner as publication-uncertain when the claim response is lost', async () => {
  const connection = { query: jest.fn().mockRejectedValue(new Error('Connection terminated')) };
  const prisma = {
    migrationJob: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ runToken: 'other-owner', publicationPending: true }),
    },
  };
  try {
    await claimMigrationJob(prisma as never, 'job-1', connection as never);
    throw new Error('expected a claim error');
  } catch (error) {
    expect(error).toBeInstanceOf(ClaimAttemptError);
    expect(error).toMatchObject({ publicationUncertain: false });
  }
});

it('does not report a restart-token miss as a terminal job', async () => {
  const connection = { query: jest.fn().mockResolvedValue({ rowCount: 0 }) };
  const prisma = {
    migrationJob: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        status: 'QUEUED',
        pullRequestUrl: 'https://github.com/acme/widgets/pull/1',
      }),
    },
  };
  await expect(
    claimMigrationJob(prisma as never, 'job', connection as never, 'old-token'),
  ).resolves.toEqual({ kind: 'moved' });
});

it.each(['COMPLETED', 'CANCELLED'])(
  'skips a %s job without assigning ownership',
  async (status) => {
    const connection = { query: jest.fn().mockResolvedValue({ rowCount: 0 }) };
    const prisma = {
      migrationJob: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({ status, pullRequestUrl: null }),
      },
    };
    await expect(claimMigrationJob(prisma as never, 'job', connection as never)).resolves.toEqual({
      kind: 'skipped',
      pullRequestUrl: null,
    });
  },
);

it('rejects a record that was superseded after ownership rotation', async () => {
  const connection = { query: jest.fn().mockResolvedValue({ rowCount: 1 }) };
  const prisma = {
    migrationJob: { findUniqueOrThrow: jest.fn().mockResolvedValue({ runToken: 'replacement' }) },
  };
  await expect(claimMigrationJob(prisma as never, 'job', connection as never)).rejects.toThrow(
    'superseded',
  );
});

it.each([
  [true, true],
  [false, false],
])(
  'preserves committed ownership when the post-claim read fails (publication pending %s)',
  async (publicationPending, publicationUncertain) => {
    let token = '';
    const connection = {
      query: jest.fn((_sql: string, values: string[]) => {
        token = values[1];
        return Promise.resolve({
          rowCount: 1,
          rows: [
            {
              run_token: token,
              status: 'PUBLISHING',
              publication_pending: publicationPending,
            },
          ],
        });
      }),
    };
    const prisma = {
      migrationJob: { findUniqueOrThrow: jest.fn().mockRejectedValue(new Error('read failed')) },
    };
    try {
      await claimMigrationJob(prisma as never, 'job', connection as never);
      throw new Error('expected a claim error');
    } catch (error) {
      expect(error).toBeInstanceOf(ClaimAttemptError);
      expect(error).toMatchObject({
        runToken: token,
        publicationUncertain,
        message: 'read failed',
      });
    }
  },
);
