import { UnrecoverableError } from 'bullmq';
import { JobStatus, LogStep } from '../common/constants';
import { claimMigrationJob, ClaimAttemptError } from './claim-job';
import { MigrationProcessor } from './migration.processor';
import type { StepLog } from './sandbox/sandbox.types';

jest.mock('./claim-job', () => ({
  ...jest.requireActual<object>('./claim-job'),
  claimMigrationJob: jest.fn(),
}));

function rawStatements(prisma: { $executeRaw: jest.Mock }): { sql: string; values: unknown[] }[] {
  return prisma.$executeRaw.mock.calls.map((call: unknown[]) => ({
    sql: (call[0] as readonly string[]).join(' '),
    values: call.slice(1),
  }));
}

function expectFailureStatement(
  prisma: { $executeRaw: jest.Mock },
  status: string,
  message: string | RegExp,
  extras: unknown[] = [],
): { sql: string; values: unknown[] } {
  const match = rawStatements(prisma).find((statement) => {
    const recorded = statement.values.some(
      (value) =>
        typeof value === 'string' &&
        (typeof message === 'string' ? value === message : message.test(value)),
    );
    return (
      statement.sql.includes('UPDATE migration_jobs') &&
      statement.sql.includes('INSERT INTO execution_logs') &&
      statement.sql.includes('IS NOT DISTINCT FROM') &&
      statement.values[0] === status &&
      recorded &&
      extras.every((value) => statement.values.includes(value))
    );
  });
  expect(match).toBeDefined();
  return match ?? { sql: '', values: [] };
}

describe('MigrationProcessor', () => {
  it('takes its concurrency from configuration().worker.concurrency', () => {
    jest.isolateModules(() => {
      jest.doMock('../config/configuration', () => ({
        ...jest.requireActual<object>('../config/configuration'),
        configuration: () => ({ worker: { concurrency: 7 } }),
      }));

      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const fresh = require('./migration.processor') as { MigrationProcessor: object };
      expect(Reflect.getMetadata('bullmq:worker_metadata', fresh.MigrationProcessor)).toEqual({
        concurrency: 7,
      });
    });
  });

  it('fails without retry when the refactor produced no changes', async () => {
    jest.mocked(claimMigrationJob).mockResolvedValue({
      kind: 'claimed',
      record: {
        kind: 'dependency',
        dependencyName: 'widgets',
        targetVersion: 'v2.0.0',
        repository: { fullName: 'acme/widgets', installationId: 1n },
      },
    } as never);

    const prisma = {
      $executeRaw: jest.fn().mockResolvedValue(0),
      withJobLock: jest.fn(
        (_id: string, run: (signal: AbortSignal, client: never) => Promise<void>) =>
          run(new AbortController().signal, {} as never),
      ),
      migrationJob: {
        update: jest.fn().mockResolvedValue(undefined),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ status: JobStatus.IN_PROGRESS }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      executionLog: { createMany: jest.fn().mockResolvedValue(undefined) },
      breakingChange: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const sandbox = {
      ensureImage: jest.fn().mockResolvedValue(undefined),
      run: jest.fn().mockResolvedValue({ ok: false, error: 'refactor produced no changes' }),
    };
    const githubToken = { getInstallationToken: jest.fn().mockResolvedValue('token') };
    const config = { get: jest.fn().mockReturnValue({ apiKey: 'key', maxAttempts: 1 }) };

    const processor = new MigrationProcessor(
      prisma as never,
      sandbox as never,
      githubToken as never,
      config as never,
    );

    await expect(
      processor.process({ data: { jobId: 'job-1', repoUrl: '' } } as never),
    ).rejects.toBeInstanceOf(UnrecoverableError);

    expectFailureStatement(prisma, JobStatus.FAILED, 'refactor produced no changes', [null]);
    expect(prisma.migrationJob.update).not.toHaveBeenCalled();
  });

  describe('an api_change job', () => {
    const CHANGE = {
      id: '1b2c3d4e-0000-4000-8000-000000000000',
      status: 'confirmed',
      kind: 'model_retired',
      operation: 'POST /v1/messages',
      field: 'claude-3-opus-20240229',
      replacement: 'claude-opus-4-1',
      effectiveAt: new Date('2026-01-05T00:00:00Z'),
      evidence: 'Claude 3 Opus is retired on January 5, 2026.',
      provider: { slug: 'anthropic' },
      snapshot: {
        source: { url: 'https://docs.anthropic.com/en/docs/about-claude/model-deprecations' },
      },
    };

    function setup(
      change: unknown = CHANGE,
      impact: unknown = { confidence: 'confirmed', files: ['src/chat.ts', 'src/summary.ts'] },
      sdk: { name: string | null; version: string | null } | null = null,
    ) {
      jest.mocked(claimMigrationJob).mockResolvedValue({
        kind: 'claimed',
        record: {
          id: 'job-1',
          kind: 'api_change',
          repositoryId: 'repo-1',
          breakingChangeId: CHANGE.id,
          dependencyName: sdk?.name ?? null,
          targetVersion: sdk?.version ?? null,
          repository: { fullName: 'acme/widgets', installationId: 1n },
        },
      } as never);

      const prisma = {
        $executeRaw: jest.fn().mockResolvedValue(0),
        withJobLock: jest.fn(
          (_id: string, run: (signal: AbortSignal, client: never) => Promise<void>) =>
            run(new AbortController().signal, {} as never),
        ),
        migrationJob: {
          update: jest.fn().mockResolvedValue(undefined),
          findUniqueOrThrow: jest.fn().mockResolvedValue({ status: JobStatus.IN_PROGRESS }),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        executionLog: { createMany: jest.fn().mockResolvedValue(undefined) },
        breakingChange: {
          findUnique: jest.fn().mockResolvedValue(change),
          findMany: jest.fn().mockResolvedValue([
            {
              kind: 'model_retired',
              operation: null,
              field: 'claude-3-sonnet-20240229',
              provider: { slug: 'anthropic' },
            },
          ]),
        },
        apiImpact: { findUnique: jest.fn().mockResolvedValue(impact) },
      };
      const sandbox = {
        ensureImage: jest.fn().mockResolvedValue(undefined),
        run: jest.fn().mockResolvedValue({
          ok: true,
          pullRequestUrl: 'https://github.com/acme/widgets/pull/9',
        }),
      };
      const processor = new MigrationProcessor(
        prisma as never,
        sandbox as never,
        { getInstallationToken: jest.fn().mockResolvedValue('token') } as never,
        { get: jest.fn().mockReturnValue({ apiKey: 'key', maxAttempts: 1 }) } as never,
      );
      const job = { data: { jobId: 'job-1', repoUrl: '' } } as never;
      return { processor, prisma, sandbox, job };
    }

    it('reconciles a published PR before migration validation or model calls on recovery', async () => {
      const { processor, prisma, sandbox, job } = setup();
      const claim = await jest.mocked(claimMigrationJob)({} as never, 'job-1', {} as never);
      if (claim.kind !== 'claimed') throw new Error('expected claim');
      jest
        .mocked(claimMigrationJob)
        .mockResolvedValue({ ...claim, record: { ...claim.record, status: JobStatus.PUBLISHING } });
      const github = (
        processor as unknown as { githubToken: { findMigrationPullRequest: jest.Mock } }
      ).githubToken;
      github.findMigrationPullRequest = jest
        .fn()
        .mockResolvedValue('https://github.com/acme/widgets/pull/9');
      Object.assign(prisma.breakingChange, {
        findUniqueOrThrow: jest.fn().mockResolvedValue(CHANGE),
      });
      await processor.process(job);
      expect(sandbox.run).not.toHaveBeenCalled();
      expect(prisma.migrationJob.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            status: JobStatus.COMPLETED,
            publicationPending: false,
            pullRequestUrl: 'https://github.com/acme/widgets/pull/9',
            errorMessage: null,
          },
        }),
      );
    });

    it('keeps publication recovery closed to cancellation on a transient reconciliation failure', async () => {
      const { processor, prisma, sandbox } = setup();
      const claim = await jest.mocked(claimMigrationJob)({} as never, 'job-1', {} as never);
      if (claim.kind !== 'claimed') throw new Error('expected claim');
      jest
        .mocked(claimMigrationJob)
        .mockResolvedValue({ ...claim, record: { ...claim.record, status: JobStatus.PUBLISHING } });
      const github = (
        processor as unknown as { githubToken: { findMigrationPullRequest: jest.Mock } }
      ).githubToken;
      github.findMigrationPullRequest = jest
        .fn()
        .mockRejectedValue(new Error('GitHub temporarily unavailable'));
      Object.assign(prisma.breakingChange, {
        findUniqueOrThrow: jest.fn().mockResolvedValue(CHANGE),
      });
      await expect(
        processor.process({
          data: { jobId: 'job-1', repoUrl: '' },
          attemptsMade: 0,
          opts: { attempts: 3 },
        } as never),
      ).rejects.toThrow('GitHub temporarily unavailable');
      expect(sandbox.run).not.toHaveBeenCalled();
      const failure = expectFailureStatement(
        prisma,
        JobStatus.PUBLISHING,
        'GitHub temporarily unavailable',
      );
      expect(failure.sql).not.toContain('publication_pending');
      expect(prisma.migrationJob.update).not.toHaveBeenCalled();
    });

    it('keeps cancellation closed after a recovery check finds no pull request', async () => {
      const { processor, prisma, sandbox } = setup();
      const claim = await jest.mocked(claimMigrationJob)({} as never, 'job-1', {} as never);
      if (claim.kind !== 'claimed') throw new Error('expected claim');
      jest.mocked(claimMigrationJob).mockResolvedValue({
        ...claim,
        record: { ...claim.record, status: JobStatus.PUBLISHING, publicationPending: true },
      });
      const github = (
        processor as unknown as { githubToken: { findMigrationPullRequest: jest.Mock } }
      ).githubToken;
      github.findMigrationPullRequest = jest.fn().mockResolvedValue(null);
      Object.assign(prisma.breakingChange, {
        findUniqueOrThrow: jest.fn().mockResolvedValue(CHANGE),
      });
      sandbox.run.mockResolvedValue({ ok: false, error: 'model rate limited', retryable: true });

      await expect(
        processor.process({
          data: { jobId: 'job-1', repoUrl: '' },
          attemptsMade: 0,
          opts: { attempts: 3 },
        } as never),
      ).rejects.toThrow('model rate limited');

      expect(sandbox.run).toHaveBeenCalledTimes(1);
      const failure = expectFailureStatement(prisma, JobStatus.QUEUED, 'model rate limited');
      expect(failure.sql).not.toContain('publication_pending');
      expect(failure.values[0]).not.toBe(JobStatus.IN_PROGRESS);
      expect(prisma.migrationJob.update).not.toHaveBeenCalled();
    });

    it('stops at a phase boundary after cancellation without failing or retrying', async () => {
      const { processor, prisma, sandbox, job } = setup();
      sandbox.run.mockImplementationOnce(async (...args: unknown[]) => {
        prisma.migrationJob.findUniqueOrThrow.mockResolvedValue({ status: JobStatus.CANCELLED });
        await (args[2] as (steps: unknown[]) => Promise<void>)([]);
        return { ok: true, pullRequestUrl: '' };
      });
      await processor.process(job);
      expect(prisma.migrationJob.update).not.toHaveBeenCalled();
    });

    it('refuses publication when cancellation wins the atomic transition', async () => {
      const { processor, prisma, sandbox, job } = setup();
      sandbox.run.mockImplementationOnce(async (...args: unknown[]) => {
        prisma.migrationJob.updateMany.mockResolvedValue({ count: 0 });
        prisma.migrationJob.findUniqueOrThrow.mockResolvedValue({ status: JobStatus.CANCELLED });
        await (args[3] as () => Promise<void>)();
        return { ok: true, pullRequestUrl: '' };
      });
      await processor.process(job);
      expect(prisma.migrationJob.update).not.toHaveBeenCalled();
    });

    it('hands the sandbox the brief, the impact files and a branch named after the change', async () => {
      const { processor, prisma, sandbox, job } = setup();

      await processor.process(job);

      expect(prisma.apiImpact.findUnique).toHaveBeenCalledWith({
        where: {
          breakingChangeId_repositoryId: { breakingChangeId: CHANGE.id, repositoryId: 'repo-1' },
        },
      });
      const params = (sandbox.run.mock.calls[0] as unknown[])[1];
      expect(params).toMatchObject({
        migration: {
          kind: 'api_change',
          change: {
            provider: 'anthropic',
            kind: 'model_retired',
            operation: 'POST /v1/messages',
            field: 'claude-3-opus-20240229',
            replacement: 'claude-opus-4-1',
            effectiveAt: '2026-01-05',
            evidence: 'Claude 3 Opus is retired on January 5, 2026.',
            sourceUrl: 'https://docs.anthropic.com/en/docs/about-claude/model-deprecations',
          },
          files: ['src/chat.ts', 'src/summary.ts'],
        },
        branchName: 'synclab/api-anthropic-claude-3-opus-20240229-1b2c3d4e',
      });
      expect(prisma.breakingChange.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            status: 'confirmed',
            kind: { in: ['model_retired', 'endpoint_removed', 'param_removed', 'param_renamed'] },
            id: { not: CHANGE.id },
          },
        }),
      );
      expect(JSON.parse((params as { validationContext: string }).validationContext)).toEqual({
        rescan: {
          target: {
            provider: 'anthropic',
            kind: 'model_retired',
            operation: 'POST /v1/messages',
            field: 'claude-3-opus-20240229',
          },
          removed: [
            {
              provider: 'anthropic',
              kind: 'model_retired',
              operation: null,
              field: 'claude-3-sonnet-20240229',
            },
          ],
        },
      });
      expect(prisma.migrationJob.update).toHaveBeenCalledWith({
        where: { id: 'job-1', runToken: undefined, status: JobStatus.PUBLISHING },
        data: {
          status: JobStatus.COMPLETED,
          publicationPending: false,
          pullRequestUrl: 'https://github.com/acme/widgets/pull/9',
          errorMessage: null,
        },
      });
    });

    it('typechecks an API change against the SDK the job names', async () => {
      const { processor, sandbox, job } = setup(CHANGE, undefined, {
        name: '@anthropic-ai/sdk',
        version: '0.60.0',
      });

      await processor.process(job);

      const params = (sandbox.run.mock.calls[0] as unknown[])[1] as {
        migration: { sdk?: { name: string; version: string } };
        validationContext: string;
      };
      expect(params.migration.sdk).toEqual({ name: '@anthropic-ai/sdk', version: '0.60.0' });
      expect(JSON.parse(params.validationContext)).toHaveProperty('typecheck', {
        package: '@anthropic-ai/sdk',
        version: '0.60.0',
      });
    });

    it('uses the bracketed SDK release for a job queued before SDK metadata was recorded', async () => {
      const versionedChange = {
        ...CHANGE,
        section:
          'Changelog / [1.3.0](https://github.com/anthropics/anthropic-sdk-typescript/compare/sdk-v1.2.0...sdk-v1.3.0) (2026-10-23) / Features',
        snapshot: {
          source: { kind: 'sdk_changelog', url: CHANGE.snapshot.source.url },
        },
      };
      const { processor, sandbox, job } = setup(versionedChange);

      await processor.process(job);

      const params = (sandbox.run.mock.calls[0] as unknown[])[1] as {
        migration: { sdk?: { name: string; version: string } };
        validationContext: string;
      };
      expect(params.migration.sdk).toEqual({ name: '@anthropic-ai/sdk', version: '1.3.0' });
      expect(JSON.parse(params.validationContext)).toHaveProperty('typecheck', {
        package: '@anthropic-ai/sdk',
        version: '1.3.0',
      });
    });

    it('uses a versioned SDK changelog for a job queued before SDK metadata was recorded', async () => {
      const versionedChange = {
        ...CHANGE,
        section: 'Changelog / 0.123.0 (2026-09-01) / Features',
        snapshot: {
          source: { kind: 'sdk_changelog', url: CHANGE.snapshot.source.url },
        },
      };
      const { processor, sandbox, job } = setup(versionedChange);

      await processor.process(job);

      const params = (sandbox.run.mock.calls[0] as unknown[])[1] as {
        migration: { sdk?: { name: string; version: string } };
        validationContext: string;
      };
      expect(params.migration.sdk).toEqual({ name: '@anthropic-ai/sdk', version: '0.123.0' });
      expect(JSON.parse(params.validationContext)).toHaveProperty('typecheck', {
        package: '@anthropic-ai/sdk',
        version: '0.123.0',
      });
    });

    it('fails for good when an API change names only half of an SDK', async () => {
      const { processor, prisma, sandbox, job } = setup(CHANGE, undefined, {
        name: '@anthropic-ai/sdk',
        version: null,
      });

      await expect(processor.process(job)).rejects.toBeInstanceOf(UnrecoverableError);

      expect(sandbox.run).not.toHaveBeenCalled();
      expectFailureStatement(prisma, JobStatus.FAILED, /both the package and the version/);
      expect(prisma.migrationJob.update).not.toHaveBeenCalled();
    });

    it.each([
      [
        'dismissed since it was queued',
        { ...CHANGE, status: 'dismissed' },
        undefined,
        /no longer confirmed/,
      ],
      ['gone', null, undefined, /no longer confirmed/],
      [
        'behavior_changed, which is only reported',
        { ...CHANGE, kind: 'behavior_changed' },
        undefined,
        /reported, never migrated/,
      ],
      [
        'no longer confirmed by the latest scan',
        CHANGE,
        { confidence: 'possible', files: ['src/chat.ts'] },
        /no longer confirms/,
      ],
      ['no longer found by the latest scan', CHANGE, null, /no longer confirms/],
    ])(
      'fails for good without running the sandbox when the change is %s',
      async (_label, change, impact, message) => {
        const { processor, prisma, sandbox, job } = setup(
          change,
          impact === undefined ? undefined : impact,
        );

        await expect(processor.process(job)).rejects.toBeInstanceOf(UnrecoverableError);

        expect(sandbox.run).not.toHaveBeenCalled();
        expectFailureStatement(prisma, JobStatus.FAILED, message);
        expect(prisma.migrationJob.update).not.toHaveBeenCalled();
      },
    );
  });

  describe('a retryable sandbox failure', () => {
    function processorFailingWith(error: string) {
      jest.mocked(claimMigrationJob).mockResolvedValue({
        kind: 'claimed',
        record: {
          kind: 'dependency',
          dependencyName: 'widgets',
          targetVersion: 'v2.0.0',
          repository: { fullName: 'acme/widgets', installationId: 1n },
        },
      } as never);

      const prisma = {
        $executeRaw: jest.fn().mockResolvedValue(0),
        withJobLock: jest.fn(
          (_id: string, run: (signal: AbortSignal, client: never) => Promise<void>) =>
            run(new AbortController().signal, {} as never),
        ),
        migrationJob: {
          update: jest.fn().mockResolvedValue(undefined),
          findUniqueOrThrow: jest.fn().mockResolvedValue({ status: JobStatus.IN_PROGRESS }),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        executionLog: { createMany: jest.fn().mockResolvedValue(undefined) },
        breakingChange: { findMany: jest.fn().mockResolvedValue([]) },
      };
      const sandbox = {
        ensureImage: jest.fn().mockResolvedValue(undefined),
        run: jest.fn().mockResolvedValue({ ok: false, error, retryable: true }),
      };
      const githubToken = { getInstallationToken: jest.fn().mockResolvedValue('token') };
      const config = { get: jest.fn().mockReturnValue({ apiKey: 'key', maxAttempts: 1 }) };
      const processor = new MigrationProcessor(
        prisma as never,
        sandbox as never,
        githubToken as never,
        config as never,
      );

      return { processor, prisma };
    }

    function attempt(attemptsMade: number) {
      return {
        data: { jobId: 'job-1', repoUrl: '' },
        attemptsMade,
        opts: { attempts: 3 },
      } as never;
    }

    it('keeps the job QUEUED while BullMQ still has attempts left', async () => {
      const { processor, prisma } = processorFailingWith('model rate limited');

      await expect(processor.process(attempt(0))).rejects.not.toBeInstanceOf(UnrecoverableError);

      // FAILED here would let a trigger during the backoff queue a second run.
      expectFailureStatement(prisma, JobStatus.QUEUED, 'model rate limited');
      expect(prisma.migrationJob.update).not.toHaveBeenCalled();
    });

    it('marks the job FAILED on the last attempt', async () => {
      const { processor, prisma } = processorFailingWith('model rate limited');

      await expect(processor.process(attempt(2))).rejects.toThrow('model rate limited');

      expectFailureStatement(prisma, JobStatus.FAILED, 'model rate limited');
      expect(prisma.migrationJob.update).not.toHaveBeenCalled();
    });
  });

  describe('a lost lock', () => {
    function attempt(attemptsMade: number) {
      return {
        data: { jobId: 'job-1', repoUrl: '' },
        attemptsMade,
        opts: { attempts: 3 },
      } as never;
    }

    function processorFor(signal: AbortSignal, row: { status: string; runToken: string | null }) {
      const query = jest.fn().mockResolvedValue({ rowCount: 0 });
      const prisma = {
        $executeRaw: jest.fn().mockResolvedValue(0),
        withJobLock: jest.fn(
          (_id: string, run: (next: AbortSignal, client: { query: jest.Mock }) => Promise<void>) =>
            run(signal, { query }),
        ),
        migrationJob: {
          update: jest.fn().mockResolvedValue(undefined),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          findUniqueOrThrow: jest.fn().mockResolvedValue(row),
        },
        executionLog: { createMany: jest.fn().mockResolvedValue(undefined) },
        breakingChange: { findMany: jest.fn().mockResolvedValue([]) },
      };
      const sandbox = {
        cleanupRun: jest.fn().mockResolvedValue(undefined),
        ensureImage: jest.fn().mockResolvedValue(undefined),
        run: jest.fn().mockResolvedValue({ ok: true }),
      };
      const processor = new MigrationProcessor(
        prisma as never,
        sandbox as never,
        { getInstallationToken: jest.fn().mockResolvedValue('token') } as never,
        { get: jest.fn().mockReturnValue({ apiKey: 'key', provider: 'anthropic' }) } as never,
      );
      return { processor, prisma, sandbox, query };
    }

    function claimed(status: string) {
      return {
        kind: 'claimed' as const,
        record: {
          kind: 'dependency',
          status,
          runToken: 'token-1',
          dependencyName: 'widgets',
          targetVersion: 'v2.0.0',
          repository: { fullName: 'acme/widgets', installationId: 1n },
        },
      } as never;
    }

    it('does not adopt a replacement token when the lock dies before this attempt reads one', async () => {
      const controller = new AbortController();
      controller.abort(new Error('lock session lost'));
      jest.mocked(claimMigrationJob).mockClear();
      const { processor, prisma, sandbox, query } = processorFor(controller.signal, {
        status: JobStatus.QUEUED,
        runToken: 'replacement-token',
      });

      await expect(processor.process(attempt(2))).rejects.toThrow('lock session lost');

      expect(claimMigrationJob).not.toHaveBeenCalled();
      expect(sandbox.run).not.toHaveBeenCalled();
      expect(prisma.migrationJob.findUniqueOrThrow).not.toHaveBeenCalled();
      expect(prisma.migrationJob.update).not.toHaveBeenCalled();
      expect(prisma.migrationJob.updateMany).not.toHaveBeenCalled();
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
      expect(query).not.toHaveBeenCalled();
    });

    it('marks a final attempt FAILED when the callback never starts and the lock is free', async () => {
      const query = jest.fn().mockResolvedValue({ rowCount: 1 });
      const prisma = {
        $executeRaw: jest.fn(),
        withJobLock: jest.fn().mockRejectedValue(new Error('connect failed')),
        withJobTryLock: jest.fn(
          async (
            _id: string,
            run: (signal: AbortSignal, client: { query: typeof query }) => Promise<void>,
          ) => {
            await run(new AbortController().signal, { query });
            return true;
          },
        ),
        migrationJob: {
          update: jest.fn(),
          updateMany: jest.fn(),
          findUniqueOrThrow: jest.fn(),
        },
      };
      const processor = new MigrationProcessor(
        prisma as never,
        { cleanupRun: jest.fn(), ensureImage: jest.fn(), run: jest.fn() } as never,
        {} as never,
        {} as never,
      );

      await expect(processor.process(attempt(2))).rejects.toThrow('connect failed');

      expect(prisma.withJobTryLock).toHaveBeenCalledWith('job-1', expect.any(Function));
      expect(query).toHaveBeenCalledTimes(1);
      const [sql, values] = query.mock.calls[0] as [string, unknown[]];
      expect(sql).toContain('UPDATE migration_jobs');
      expect(sql).toContain('INSERT INTO execution_logs');
      expect(sql).toContain('restart_token IS NOT DISTINCT FROM');
      expect(sql).not.toContain('publication_pending');
      expect(sql).not.toContain('run_token');
      expect(values).toEqual([
        JobStatus.FAILED,
        'connect failed',
        'job-1',
        null,
        JobStatus.QUEUED,
        JobStatus.IN_PROGRESS,
        JobStatus.PUBLISHING,
        LogStep.FAILED,
      ]);
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
      expect(prisma.migrationJob.findUniqueOrThrow).not.toHaveBeenCalled();
    });

    it('does not write a final connect failure on another connection when the try-lock write fails', async () => {
      const query = jest.fn().mockRejectedValue(new Error('lock session lost'));
      const prisma = {
        $executeRaw: jest.fn(),
        withJobLock: jest.fn().mockRejectedValue(new Error('connect failed')),
        withJobTryLock: jest.fn(
          async (
            _id: string,
            run: (signal: AbortSignal, client: { query: typeof query }) => Promise<void>,
          ) => {
            await run(new AbortController().signal, { query });
            return true;
          },
        ),
        migrationJob: { findUniqueOrThrow: jest.fn(), update: jest.fn() },
      };
      const processor = new MigrationProcessor(
        prisma as never,
        {} as never,
        {} as never,
        {} as never,
      );

      await expect(processor.process(attempt(2))).rejects.toThrow('connect failed');

      expect(query).toHaveBeenCalledTimes(1);
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
      expect(prisma.migrationJob.update).not.toHaveBeenCalled();
      expect(prisma.migrationJob.findUniqueOrThrow).not.toHaveBeenCalled();
    });

    it('does not write a final connect failure after the try-lock session has died', async () => {
      const controller = new AbortController();
      controller.abort(new Error('lock session lost'));
      const query = jest.fn();
      const prisma = {
        $executeRaw: jest.fn(),
        withJobLock: jest.fn().mockRejectedValue(new Error('connect failed')),
        withJobTryLock: jest.fn(
          async (
            _id: string,
            run: (signal: AbortSignal, client: { query: typeof query }) => Promise<void>,
          ) => {
            await run(controller.signal, { query });
            controller.signal.throwIfAborted();
            return true;
          },
        ),
        migrationJob: { findUniqueOrThrow: jest.fn() },
      };
      const processor = new MigrationProcessor(
        prisma as never,
        {} as never,
        {} as never,
        {} as never,
      );

      await expect(processor.process(attempt(2))).rejects.toThrow('connect failed');

      expect(query).not.toHaveBeenCalled();
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
      expect(prisma.migrationJob.findUniqueOrThrow).not.toHaveBeenCalled();
    });

    it('leaves the row unchanged when a final connect failure cannot take the lock', async () => {
      const prisma = {
        $executeRaw: jest.fn(),
        withJobLock: jest.fn().mockRejectedValue(new Error('connect failed')),
        withJobTryLock: jest.fn().mockResolvedValue(false),
        migrationJob: { findUniqueOrThrow: jest.fn() },
      };
      const processor = new MigrationProcessor(
        prisma as never,
        {} as never,
        {} as never,
        {} as never,
      );

      await expect(processor.process(attempt(2))).rejects.toThrow('connect failed');

      expect(prisma.$executeRaw).not.toHaveBeenCalled();
      expect(prisma.migrationJob.findUniqueOrThrow).not.toHaveBeenCalled();
    });

    it('does not record a connect failure while BullMQ still has attempts left', async () => {
      const prisma = {
        $executeRaw: jest.fn(),
        withJobLock: jest.fn().mockRejectedValue(new Error('connect failed')),
        withJobTryLock: jest.fn(),
      };
      const processor = new MigrationProcessor(
        prisma as never,
        {} as never,
        {} as never,
        {} as never,
      );

      await expect(processor.process(attempt(0))).rejects.toThrow('connect failed');

      expect(prisma.withJobTryLock).not.toHaveBeenCalled();
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
    });

    it('leaves the queued job alone when BullMQ will retry the attempt', async () => {
      const controller = new AbortController();
      controller.abort(new Error('lock session lost'));
      jest.mocked(claimMigrationJob).mockClear();
      const { processor, prisma, query } = processorFor(controller.signal, {
        status: JobStatus.QUEUED,
        runToken: null,
      });

      await expect(processor.process(attempt(0))).rejects.toThrow('lock session lost');

      expect(prisma.migrationJob.updateMany).not.toHaveBeenCalled();
      expect(prisma.migrationJob.update).not.toHaveBeenCalled();
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
      expect(query).not.toHaveBeenCalled();
    });

    it('keeps an owned in-progress job queued while attempts remain', async () => {
      const controller = new AbortController();
      jest.mocked(claimMigrationJob).mockImplementation(async () => {
        await Promise.resolve();
        controller.abort(new Error('lock session lost'));
        return claimed(JobStatus.IN_PROGRESS);
      });
      const { processor, prisma } = processorFor(controller.signal, {
        status: JobStatus.IN_PROGRESS,
        runToken: 'token-1',
      });

      await expect(processor.process(attempt(0))).rejects.toThrow('lock session lost');

      expectFailureStatement(prisma, JobStatus.QUEUED, 'lock session lost', ['token-1']);
      expect(prisma.migrationJob.update).not.toHaveBeenCalled();
      expect(prisma.migrationJob.updateMany).not.toHaveBeenCalled();
    });

    it('keeps publication recovery in place when the lock drops before reconciliation', async () => {
      const controller = new AbortController();
      jest.mocked(claimMigrationJob).mockImplementation(async () => {
        await Promise.resolve();
        controller.abort(new Error('lock session lost'));
        return claimed(JobStatus.PUBLISHING);
      });
      const { processor, prisma } = processorFor(controller.signal, {
        status: JobStatus.PUBLISHING,
        runToken: 'token-1',
      });

      await expect(processor.process(attempt(0))).rejects.toThrow('lock session lost');

      const failure = expectFailureStatement(prisma, JobStatus.PUBLISHING, 'lock session lost', [
        'token-1',
      ]);
      expect(failure.sql).not.toContain('publication_pending');
      expect(prisma.migrationJob.update).not.toHaveBeenCalled();
    });

    it('fails an owned job when the lock drops during the sandbox on the last attempt', async () => {
      const controller = new AbortController();
      jest.mocked(claimMigrationJob).mockResolvedValue(claimed(JobStatus.IN_PROGRESS));
      const { processor, prisma, sandbox } = processorFor(controller.signal, {
        status: JobStatus.IN_PROGRESS,
        runToken: 'token-1',
      });
      sandbox.run.mockImplementation(async () => {
        await Promise.resolve();
        controller.abort(new Error('lock session lost'));
        throw new Error('lock session lost');
      });

      await expect(processor.process(attempt(2))).rejects.toThrow('lock session lost');

      expectFailureStatement(prisma, JobStatus.FAILED, 'lock session lost', ['token-1']);
      expect(prisma.migrationJob.update).not.toHaveBeenCalled();
    });

    it.each([JobStatus.QUEUED, JobStatus.IN_PROGRESS, JobStatus.PUBLISHING])(
      'records final cleanup failure for %s before claiming',
      async (status) => {
        const controller = new AbortController();
        jest.mocked(claimMigrationJob).mockClear();
        const { processor, prisma, sandbox } = processorFor(controller.signal, {
          status,
          runToken: 'token-1',
        });
        sandbox.cleanupRun.mockRejectedValue(new Error('Docker unavailable'));
        await expect(processor.process(attempt(2))).rejects.toThrow('Docker unavailable');
        expect(claimMigrationJob).not.toHaveBeenCalled();
        expect(prisma.migrationJob.updateMany).not.toHaveBeenCalled();
        const failure = expectFailureStatement(prisma, JobStatus.FAILED, 'Docker unavailable', [
          'token-1',
          null,
        ]);
        expect(failure.sql).toContain('restart_token IS NOT DISTINCT FROM');
      },
    );

    it('records a final partially committed claim failure under its new ownership token', async () => {
      const controller = new AbortController();
      jest
        .mocked(claimMigrationJob)
        .mockRejectedValue(
          new ClaimAttemptError('committed-token', true, new Error('read failed')),
        );
      const { processor, prisma } = processorFor(controller.signal, {
        status: JobStatus.QUEUED,
        runToken: 'previous-token',
      });
      await expect(processor.process(attempt(2))).rejects.toThrow('read failed');
      const failure = expectFailureStatement(prisma, JobStatus.FAILED, 'read failed', [
        'committed-token',
      ]);
      expect(failure.sql).toContain('run_token IS NOT DISTINCT FROM');
      expect(failure.sql).not.toContain('restart_token');
    });

    it('records final claim SQL failure when ownership never committed', async () => {
      const controller = new AbortController();
      jest
        .mocked(claimMigrationJob)
        .mockRejectedValue(
          new ClaimAttemptError('uncommitted-token', true, new Error('SQL rejected')),
        );
      const { processor, prisma } = processorFor(controller.signal, {
        status: JobStatus.QUEUED,
        runToken: 'previous-token',
      });
      await expect(processor.process(attempt(2))).rejects.toThrow('SQL rejected');
      expect(prisma.migrationJob.updateMany).not.toHaveBeenCalled();
      const failure = expectFailureStatement(prisma, JobStatus.FAILED, 'SQL rejected', [
        'previous-token',
        null,
      ]);
      expect(failure.sql).toContain('restart_token IS NOT DISTINCT FROM');
    });

    it('does not overwrite a cancelled job or another owner', async () => {
      const cancelledSignal = new AbortController();
      jest.mocked(claimMigrationJob).mockImplementation(async () => {
        await Promise.resolve();
        cancelledSignal.abort(new Error('lock session lost'));
        return claimed(JobStatus.IN_PROGRESS);
      });
      const cancelled = processorFor(cancelledSignal.signal, {
        status: JobStatus.CANCELLED,
        runToken: 'token-1',
      });

      await expect(cancelled.processor.process(attempt(2))).rejects.toThrow('lock session lost');
      expect(cancelled.prisma.migrationJob.update).not.toHaveBeenCalled();
      expect(cancelled.prisma.$executeRaw).not.toHaveBeenCalled();

      const supersededSignal = new AbortController();
      jest.mocked(claimMigrationJob).mockImplementation(async () => {
        await Promise.resolve();
        supersededSignal.abort(new Error('lock session lost'));
        return claimed(JobStatus.IN_PROGRESS);
      });
      const superseded = processorFor(supersededSignal.signal, {
        status: JobStatus.IN_PROGRESS,
        runToken: 'token-2',
      });

      await expect(superseded.processor.process(attempt(2))).rejects.toThrow('lock session lost');
      expect(superseded.prisma.migrationJob.update).not.toHaveBeenCalled();
      expect(superseded.prisma.$executeRaw).not.toHaveBeenCalled();
    });

    it('does not fail a publishing row from a token read after the lock session is already dead', async () => {
      const controller = new AbortController();
      controller.abort(new Error('lock session lost'));
      jest.mocked(claimMigrationJob).mockClear();
      const { processor, prisma, sandbox, query } = processorFor(controller.signal, {
        status: JobStatus.PUBLISHING,
        runToken: 'token-1',
      });

      await expect(processor.process(attempt(2))).rejects.toThrow('lock session lost');

      expect(claimMigrationJob).not.toHaveBeenCalled();
      expect(sandbox.run).not.toHaveBeenCalled();
      expect(prisma.migrationJob.findUniqueOrThrow).not.toHaveBeenCalled();
      expect(prisma.migrationJob.update).not.toHaveBeenCalled();
      expect(prisma.migrationJob.updateMany).not.toHaveBeenCalled();
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
      expect(query).not.toHaveBeenCalled();
    });

    it('does not record FAILED when the lock dies after reading a null token on the last attempt', async () => {
      const controller = new AbortController();
      const { processor, prisma, query } = processorFor(controller.signal, {
        status: JobStatus.QUEUED,
        runToken: null,
      });
      prisma.migrationJob.findUniqueOrThrow.mockImplementation(() => {
        controller.abort(new Error('Connection terminated unexpectedly'));
        return { status: JobStatus.QUEUED, runToken: null };
      });

      await expect(processor.process(attempt(2))).rejects.toThrow(
        'Connection terminated unexpectedly',
      );

      expect(query).not.toHaveBeenCalled();
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
      expect(prisma.migrationJob.update).not.toHaveBeenCalled();
    });

    it('records a final failure on the lock connection when the row read throws before a token is known', async () => {
      const { processor, prisma, query } = processorFor(new AbortController().signal, {
        status: JobStatus.QUEUED,
        runToken: null,
      });
      prisma.migrationJob.findUniqueOrThrow.mockRejectedValue(new Error('row read failed'));

      await expect(processor.process(attempt(2))).rejects.toThrow('row read failed');

      expect(query).toHaveBeenCalledTimes(1);
      const [sql, values] = query.mock.calls[0] as [string, unknown[]];
      expect(sql).toContain('UPDATE migration_jobs');
      expect(sql).toContain('INSERT INTO execution_logs');
      expect(sql).toContain('restart_token IS NOT DISTINCT FROM');
      expect(sql).not.toContain('run_token');
      expect(sql).not.toContain('publication_pending');
      expect(values).toEqual([
        JobStatus.FAILED,
        'row read failed',
        'job-1',
        null,
        JobStatus.QUEUED,
        JobStatus.IN_PROGRESS,
        JobStatus.PUBLISHING,
        LogStep.FAILED,
      ]);
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
      expect(prisma.migrationJob.update).not.toHaveBeenCalled();
    });

    it('does not use another connection when the lock session rejects that final failure write', async () => {
      const { processor, prisma, query } = processorFor(new AbortController().signal, {
        status: JobStatus.QUEUED,
        runToken: null,
      });
      prisma.migrationJob.findUniqueOrThrow.mockRejectedValue(new Error('row read failed'));
      query.mockRejectedValue(new Error('lock session lost'));

      await expect(processor.process(attempt(2))).rejects.toThrow('row read failed');

      expect(query).toHaveBeenCalledTimes(1);
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
      expect(prisma.migrationJob.update).not.toHaveBeenCalled();
    });

    it('names the sandbox with the job id and run token', async () => {
      jest.mocked(claimMigrationJob).mockResolvedValue(claimed(JobStatus.IN_PROGRESS));
      const { processor, sandbox } = processorFor(new AbortController().signal, {
        status: JobStatus.IN_PROGRESS,
        runToken: 'token-1',
      });

      await processor.process(attempt(0));

      expect(sandbox.run).toHaveBeenCalledWith(
        'job-1-token-1',
        expect.anything(),
        expect.any(Function),
        expect.any(Function),
        expect.any(AbortSignal),
      );
    });

    function ownedLog(prisma: { $executeRaw: jest.Mock }, step: string) {
      return rawStatements(prisma).find(
        (statement) =>
          statement.values.includes(step) &&
          statement.sql.includes('INSERT INTO execution_logs') &&
          !statement.sql.includes('UPDATE migration_jobs'),
      );
    }

    it('does not append STARTED once the run token has moved on', async () => {
      jest.mocked(claimMigrationJob).mockResolvedValue(claimed(JobStatus.IN_PROGRESS));
      const { processor, prisma, sandbox } = processorFor(new AbortController().signal, {
        status: JobStatus.QUEUED,
        runToken: 'token-1',
      });
      let reads = 0;
      prisma.migrationJob.findUniqueOrThrow.mockImplementation(() => {
        reads += 1;
        if (reads === 1) return { status: JobStatus.QUEUED, runToken: 'token-1' };
        return { status: JobStatus.IN_PROGRESS, runToken: 'token-2' };
      });

      await processor.process(attempt(0));

      const started = ownedLog(prisma, 'STARTED');
      expect(started?.values).toContain('token-1');
      expect(started?.sql).toContain('run_token IS NOT DISTINCT FROM');
      expect(prisma.executionLog.createMany).not.toHaveBeenCalled();
      expect(sandbox.run).not.toHaveBeenCalled();
    });

    it('binds a phase log to the attempt token instead of appending it later', async () => {
      jest.mocked(claimMigrationJob).mockResolvedValue(claimed(JobStatus.IN_PROGRESS));
      const { processor, prisma, sandbox } = processorFor(new AbortController().signal, {
        status: JobStatus.IN_PROGRESS,
        runToken: 'token-1',
      });
      sandbox.run.mockImplementation(
        async (_id, _params, onSteps: (steps: StepLog[]) => Promise<void>) => {
          prisma.migrationJob.findUniqueOrThrow.mockResolvedValue({
            status: JobStatus.IN_PROGRESS,
            runToken: 'token-2',
          });
          await onSteps([{ step: LogStep.CLONE, output: 'cloned' }]);
          return { ok: true, pullRequestUrl: 'https://github.com/acme/widgets/pull/1' };
        },
      );

      await processor.process(attempt(0));

      const clone = ownedLog(prisma, 'CLONE');
      expect(clone?.values).toEqual(expect.arrayContaining(['CLONE', 'cloned', 'token-1']));
      expect(clone?.sql).toContain('run_token IS NOT DISTINCT FROM');
      expect(prisma.executionLog.createMany).not.toHaveBeenCalled();
    });

    it('keeps a finished phase log when this attempt still owns a cancelled job', async () => {
      jest.mocked(claimMigrationJob).mockResolvedValue(claimed(JobStatus.IN_PROGRESS));
      const { processor, prisma, sandbox } = processorFor(new AbortController().signal, {
        status: JobStatus.IN_PROGRESS,
        runToken: 'token-1',
      });
      sandbox.run.mockImplementation(
        async (_id, _params, onSteps: (steps: StepLog[]) => Promise<void>) => {
          prisma.migrationJob.findUniqueOrThrow.mockResolvedValue({
            status: JobStatus.CANCELLED,
            runToken: 'token-1',
          });
          await onSteps([{ step: LogStep.CLONE, output: 'cloned' }]);
          return { ok: true, pullRequestUrl: '' };
        },
      );

      await processor.process(attempt(0));

      const clone = ownedLog(prisma, 'CLONE');
      expect(clone?.values).toContain('token-1');
      expect(clone?.sql).toContain('run_token IS NOT DISTINCT FROM');
      expect(clone?.sql).not.toContain('CANCELLED');
      expect(prisma.migrationJob.update).not.toHaveBeenCalled();
    });

    it('does not log a terminal skip when a restart moves the token during cleanup', async () => {
      jest.mocked(claimMigrationJob).mockResolvedValue({ kind: 'moved' });
      const { processor, prisma, sandbox } = processorFor(new AbortController().signal, {
        status: JobStatus.QUEUED,
        runToken: 'token-1',
      });

      await processor.process(attempt(0));

      expect(sandbox.cleanupRun).toHaveBeenCalledWith('job-1-token-1');
      expect(sandbox.run).not.toHaveBeenCalled();
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
      expect(prisma.executionLog.createMany).not.toHaveBeenCalled();
      expect(prisma.migrationJob.update).not.toHaveBeenCalled();
    });

    it('logs SKIPPED only while the row is still completed or cancelled', async () => {
      jest.mocked(claimMigrationJob).mockResolvedValue({
        kind: 'skipped',
        pullRequestUrl: 'https://github.com/acme/widgets/pull/4',
      });
      const { processor, prisma, sandbox } = processorFor(new AbortController().signal, {
        status: JobStatus.COMPLETED,
        runToken: 'token-1',
      });

      await processor.process(attempt(0));

      const skipped = ownedLog(prisma, 'SKIPPED');
      expect(skipped?.values).toEqual(
        expect.arrayContaining([
          'SKIPPED',
          'Job is already terminal (https://github.com/acme/widgets/pull/4).',
          JobStatus.COMPLETED,
          JobStatus.CANCELLED,
        ]),
      );
      expect(skipped?.sql).toContain('FOR UPDATE');
      expect(sandbox.run).not.toHaveBeenCalled();
      expect(prisma.executionLog.createMany).not.toHaveBeenCalled();
    });

    function failOwnershipReadAfter(
      prisma: { migrationJob: { findUniqueOrThrow: jest.Mock } },
      successes: number,
    ) {
      let reads = 0;
      prisma.migrationJob.findUniqueOrThrow.mockImplementation(() => {
        reads += 1;
        if (reads <= successes) return { status: JobStatus.IN_PROGRESS, runToken: 'token-1' };
        throw new Error('row read failed');
      });
    }

    function expectOwnedLockFailure(query: jest.Mock, status: string, message: string) {
      expect(query).toHaveBeenCalledTimes(1);
      const [sql, values] = query.mock.calls[0] as [string, unknown[]];
      expect(sql).toContain('UPDATE migration_jobs');
      expect(sql).toContain('INSERT INTO execution_logs');
      expect(sql).toContain('run_token IS NOT DISTINCT FROM');
      expect(sql).not.toContain('restart_token');
      expect(sql).not.toContain('publication_pending');
      expect(values).toEqual([
        status,
        message,
        'job-1',
        'token-1',
        JobStatus.IN_PROGRESS,
        JobStatus.PUBLISHING,
        LogStep.FAILED,
      ]);
    }

    function expectNoPoolJobUpdate(prisma: { $executeRaw: jest.Mock }) {
      expect(
        rawStatements(prisma).some((statement) => statement.sql.includes('UPDATE migration_jobs')),
      ).toBe(false);
    }

    it('records an unrecoverable sandbox failure when the ownership read throws', async () => {
      jest.mocked(claimMigrationJob).mockResolvedValue(claimed(JobStatus.IN_PROGRESS));
      const { processor, prisma, sandbox, query } = processorFor(new AbortController().signal, {
        status: JobStatus.IN_PROGRESS,
        runToken: 'token-1',
      });
      failOwnershipReadAfter(prisma, 2);
      sandbox.run.mockResolvedValue({ ok: false, error: 'refactor produced no changes' });

      const run = processor.process(attempt(0));
      await expect(run).rejects.toBeInstanceOf(UnrecoverableError);
      await expect(run).rejects.toThrow('refactor produced no changes');

      expectOwnedLockFailure(query, JobStatus.FAILED, 'refactor produced no changes');
      expectNoPoolJobUpdate(prisma);
    });

    it('keeps a retryable failure queued when the ownership read throws', async () => {
      jest.mocked(claimMigrationJob).mockResolvedValue(claimed(JobStatus.IN_PROGRESS));
      const { processor, prisma, sandbox, query } = processorFor(new AbortController().signal, {
        status: JobStatus.IN_PROGRESS,
        runToken: 'token-1',
      });
      failOwnershipReadAfter(prisma, 2);
      sandbox.run.mockResolvedValue({ ok: false, error: 'model rate limited', retryable: true });

      const run = processor.process(attempt(0));
      await expect(run).rejects.toThrow('model rate limited');
      await expect(run).rejects.not.toBeInstanceOf(UnrecoverableError);

      expectOwnedLockFailure(query, JobStatus.QUEUED, 'model rate limited');
      expectNoPoolJobUpdate(prisma);
    });

    it('keeps publication in progress when the ownership read throws before reconciliation', async () => {
      jest.mocked(claimMigrationJob).mockResolvedValue(claimed(JobStatus.PUBLISHING));
      const { processor, prisma, sandbox, query } = processorFor(new AbortController().signal, {
        status: JobStatus.PUBLISHING,
        runToken: 'token-1',
      });
      failOwnershipReadAfter(prisma, 1);
      (
        processor as unknown as { githubToken: { getInstallationToken: jest.Mock } }
      ).githubToken.getInstallationToken.mockRejectedValue(new Error('token unavailable'));

      const run = processor.process(attempt(0));
      await expect(run).rejects.toThrow('token unavailable');

      expect(sandbox.run).not.toHaveBeenCalled();
      expectOwnedLockFailure(query, JobStatus.PUBLISHING, 'token unavailable');
      expectNoPoolJobUpdate(prisma);
    });

    it('records a final cancellation-check failure when that read throws', async () => {
      jest.mocked(claimMigrationJob).mockResolvedValue(claimed(JobStatus.IN_PROGRESS));
      const { processor, prisma, sandbox, query } = processorFor(new AbortController().signal, {
        status: JobStatus.IN_PROGRESS,
        runToken: 'token-1',
      });
      failOwnershipReadAfter(prisma, 1);

      const run = processor.process(attempt(2));
      await expect(run).rejects.toThrow('row read failed');
      await expect(run).rejects.not.toBeInstanceOf(UnrecoverableError);

      expect(sandbox.run).not.toHaveBeenCalled();
      expectOwnedLockFailure(query, JobStatus.FAILED, 'row read failed');
      expectNoPoolJobUpdate(prisma);
    });

    it('writes nothing when the ownership read throws after the lock session died', async () => {
      const controller = new AbortController();
      jest.mocked(claimMigrationJob).mockResolvedValue(claimed(JobStatus.IN_PROGRESS));
      const { processor, prisma, sandbox, query } = processorFor(controller.signal, {
        status: JobStatus.IN_PROGRESS,
        runToken: 'token-1',
      });
      failOwnershipReadAfter(prisma, 2);
      sandbox.run.mockImplementation(() => {
        controller.abort(new Error('lock session lost'));
        throw new UnrecoverableError('refactor produced no changes');
      });

      const run = processor.process(attempt(2));
      await expect(run).rejects.toBeInstanceOf(UnrecoverableError);
      await expect(run).rejects.toThrow('refactor produced no changes');

      expect(query).not.toHaveBeenCalled();
      expectNoPoolJobUpdate(prisma);
    });

    it('does not use the pool when the lock connection rejects the owned failure', async () => {
      jest.mocked(claimMigrationJob).mockResolvedValue(claimed(JobStatus.IN_PROGRESS));
      const { processor, prisma, sandbox, query } = processorFor(new AbortController().signal, {
        status: JobStatus.IN_PROGRESS,
        runToken: 'token-1',
      });
      failOwnershipReadAfter(prisma, 2);
      sandbox.run.mockResolvedValue({ ok: false, error: 'refactor produced no changes' });
      query.mockRejectedValue(new Error('lock session lost'));

      const run = processor.process(attempt(0));
      await expect(run).rejects.toBeInstanceOf(UnrecoverableError);
      await expect(run).rejects.toThrow('refactor produced no changes');

      expect(query).toHaveBeenCalledTimes(1);
      expectNoPoolJobUpdate(prisma);
    });
  });
});
