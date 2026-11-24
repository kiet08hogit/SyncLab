import { UnrecoverableError } from 'bullmq';
import { JobStatus } from '../common/constants';
import { claimMigrationJob, ClaimAttemptError } from './claim-job';
import { MigrationProcessor } from './migration.processor';

jest.mock('./claim-job', () => ({
  ...jest.requireActual<object>('./claim-job'),
  claimMigrationJob: jest.fn(),
}));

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

    expect(prisma.migrationJob.update).toHaveBeenCalledWith({
      where: {
        id: 'job-1',
        runToken: undefined,
        status: { in: [JobStatus.IN_PROGRESS, JobStatus.PUBLISHING] },
      },
      data: { status: JobStatus.FAILED, errorMessage: 'refactor produced no changes' },
    });
    const statuses = prisma.migrationJob.update.mock.calls.map(
      ([args]: [{ data: { status: string } }]) => args.data.status,
    );
    expect(statuses).not.toContain(JobStatus.COMPLETED);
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
      expect(prisma.migrationJob.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { status: JobStatus.PUBLISHING, errorMessage: 'GitHub temporarily unavailable' },
        }),
      );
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
      expect(prisma.migrationJob.update).toHaveBeenCalledWith({
        where: {
          id: 'job-1',
          runToken: undefined,
          status: { in: [JobStatus.IN_PROGRESS, JobStatus.PUBLISHING] },
        },
        data: { status: JobStatus.QUEUED, errorMessage: 'model rate limited' },
      });
      const writes = prisma.migrationJob.update.mock.calls.map(
        ([args]: [{ data: { publicationPending?: boolean; status: string } }]) => args.data,
      );
      expect(writes).not.toContainEqual(expect.objectContaining({ publicationPending: false }));
      expect(writes).not.toContainEqual(expect.objectContaining({ status: JobStatus.IN_PROGRESS }));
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
      expect(prisma.migrationJob.update).toHaveBeenCalledWith({
        where: {
          id: 'job-1',
          runToken: undefined,
          status: { in: [JobStatus.IN_PROGRESS, JobStatus.PUBLISHING] },
        },
        data: {
          status: JobStatus.FAILED,
          errorMessage: expect.stringMatching(/both the package and the version/) as unknown,
        },
      });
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
        expect(prisma.migrationJob.update).toHaveBeenCalledWith({
          where: {
            id: 'job-1',
            runToken: undefined,
            status: { in: [JobStatus.IN_PROGRESS, JobStatus.PUBLISHING] },
          },
          data: {
            status: JobStatus.FAILED,
            errorMessage: expect.stringMatching(message) as unknown,
          },
        });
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
      expect(prisma.migrationJob.update).toHaveBeenCalledWith({
        where: {
          id: 'job-1',
          runToken: undefined,
          status: { in: [JobStatus.IN_PROGRESS, JobStatus.PUBLISHING] },
        },
        data: { status: JobStatus.QUEUED, errorMessage: 'model rate limited' },
      });
    });

    it('marks the job FAILED on the last attempt', async () => {
      const { processor, prisma } = processorFailingWith('model rate limited');

      await expect(processor.process(attempt(2))).rejects.toThrow('model rate limited');

      expect(prisma.migrationJob.update).toHaveBeenCalledWith({
        where: {
          id: 'job-1',
          runToken: undefined,
          status: { in: [JobStatus.IN_PROGRESS, JobStatus.PUBLISHING] },
        },
        data: { status: JobStatus.FAILED, errorMessage: 'model rate limited' },
      });
    });
  });

  describe('a lost lock', () => {
    const ownedWhere = {
      id: 'job-1',
      runToken: 'token-1',
      status: { in: [JobStatus.IN_PROGRESS, JobStatus.PUBLISHING] },
    };

    function attempt(attemptsMade: number) {
      return {
        data: { jobId: 'job-1', repoUrl: '' },
        attemptsMade,
        opts: { attempts: 3 },
      } as never;
    }

    function processorFor(signal: AbortSignal, row: { status: string; runToken: string | null }) {
      const prisma = {
        withJobLock: jest.fn(
          (_id: string, run: (next: AbortSignal, client: never) => Promise<void>) =>
            run(signal, {} as never),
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
      return { processor, prisma, sandbox };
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

    it('fails a still-queued job when the lock drops before claim on the last attempt', async () => {
      const controller = new AbortController();
      controller.abort(new Error('lock session lost'));
      jest.mocked(claimMigrationJob).mockClear();
      const { processor, prisma, sandbox } = processorFor(controller.signal, {
        status: JobStatus.QUEUED,
        runToken: null,
      });

      await expect(processor.process(attempt(2))).rejects.toThrow('lock session lost');

      expect(claimMigrationJob).not.toHaveBeenCalled();
      expect(sandbox.run).not.toHaveBeenCalled();
      expect(prisma.migrationJob.update).not.toHaveBeenCalled();
      expect(prisma.migrationJob.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'job-1',
          restartToken: null,
          status: { in: [JobStatus.QUEUED, JobStatus.IN_PROGRESS, JobStatus.PUBLISHING] },
          runToken: null,
        },
        data: { status: JobStatus.FAILED, errorMessage: 'lock session lost' },
      });
    });

    it('leaves the queued job alone when BullMQ will retry the attempt', async () => {
      const controller = new AbortController();
      controller.abort(new Error('lock session lost'));
      jest.mocked(claimMigrationJob).mockClear();
      const { processor, prisma } = processorFor(controller.signal, {
        status: JobStatus.QUEUED,
        runToken: null,
      });

      await expect(processor.process(attempt(0))).rejects.toThrow('lock session lost');

      expect(prisma.migrationJob.updateMany).not.toHaveBeenCalled();
      expect(prisma.migrationJob.update).not.toHaveBeenCalled();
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

      expect(prisma.migrationJob.update).toHaveBeenCalledWith({
        where: ownedWhere,
        data: { status: JobStatus.QUEUED, errorMessage: 'lock session lost' },
      });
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

      expect(prisma.migrationJob.update).toHaveBeenCalledWith({
        where: ownedWhere,
        data: { status: JobStatus.PUBLISHING, errorMessage: 'lock session lost' },
      });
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

      expect(prisma.migrationJob.update).toHaveBeenCalledWith({
        where: ownedWhere,
        data: { status: JobStatus.FAILED, errorMessage: 'lock session lost' },
      });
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
        expect(prisma.migrationJob.updateMany).toHaveBeenCalledWith({
          where: {
            id: 'job-1',
            restartToken: null,
            status: { in: [JobStatus.QUEUED, JobStatus.IN_PROGRESS, JobStatus.PUBLISHING] },
            runToken: 'token-1',
          },
          data: { status: JobStatus.FAILED, errorMessage: 'Docker unavailable' },
        });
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
      expect(prisma.migrationJob.update).toHaveBeenCalledWith({
        where: {
          id: 'job-1',
          runToken: 'committed-token',
          status: { in: [JobStatus.IN_PROGRESS, JobStatus.PUBLISHING] },
        },
        data: { status: JobStatus.FAILED, errorMessage: 'read failed' },
      });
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
      expect(prisma.migrationJob.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'job-1',
          restartToken: null,
          runToken: 'previous-token',
          status: { in: [JobStatus.QUEUED, JobStatus.IN_PROGRESS, JobStatus.PUBLISHING] },
        },
        data: { status: JobStatus.FAILED, errorMessage: 'SQL rejected' },
      });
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
    });

    it('fails the current run token when the lock drops before the row is read on the last attempt', async () => {
      const controller = new AbortController();
      controller.abort(new Error('lock session lost'));
      jest.mocked(claimMigrationJob).mockClear();
      const { processor, prisma, sandbox } = processorFor(controller.signal, {
        status: JobStatus.PUBLISHING,
        runToken: 'token-1',
      });

      await expect(processor.process(attempt(2))).rejects.toThrow('lock session lost');

      expect(claimMigrationJob).not.toHaveBeenCalled();
      expect(sandbox.run).not.toHaveBeenCalled();
      expect(prisma.migrationJob.update).not.toHaveBeenCalled();
      expect(prisma.migrationJob.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'job-1',
          restartToken: null,
          status: { in: [JobStatus.QUEUED, JobStatus.IN_PROGRESS, JobStatus.PUBLISHING] },
          runToken: 'token-1',
        },
        data: { status: JobStatus.FAILED, errorMessage: 'lock session lost' },
      });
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

    function loggedSteps(prisma: {
      executionLog: { createMany: jest.Mock };
    }): string[] {
      return prisma.executionLog.createMany.mock.calls.flatMap(
        ([args]: [{ data: { step: string }[] }]) => args.data.map((row) => row.step),
      );
    }

    it('does not log STARTED after the run token has moved on', async () => {
      jest.mocked(claimMigrationJob).mockResolvedValue(claimed(JobStatus.IN_PROGRESS));
      const { processor, prisma, sandbox } = processorFor(new AbortController().signal, {
        status: JobStatus.QUEUED,
        runToken: 'token-1',
      });
      let reads = 0;
      prisma.migrationJob.findUniqueOrThrow.mockImplementation(async () => {
        reads += 1;
        if (reads === 1) return { status: JobStatus.QUEUED, runToken: 'token-1' };
        return { status: JobStatus.IN_PROGRESS, runToken: 'token-2' };
      });

      await processor.process(attempt(0));

      expect(loggedSteps(prisma)).not.toContain('STARTED');
      expect(sandbox.run).not.toHaveBeenCalled();
    });

    it('skips a phase log once the run token has moved on', async () => {
      jest.mocked(claimMigrationJob).mockResolvedValue(claimed(JobStatus.IN_PROGRESS));
      const { processor, prisma, sandbox } = processorFor(new AbortController().signal, {
        status: JobStatus.IN_PROGRESS,
        runToken: 'token-1',
      });
      sandbox.run.mockImplementation(async (_id, _params, onSteps) => {
        prisma.migrationJob.findUniqueOrThrow.mockResolvedValue({
          status: JobStatus.IN_PROGRESS,
          runToken: 'token-2',
        });
        await onSteps([{ step: 'CLONE', output: 'cloned' }]);
        return { ok: true, pullRequestUrl: 'https://github.com/acme/widgets/pull/1' };
      });

      await processor.process(attempt(0));

      const steps = loggedSteps(prisma);
      expect(steps).toContain('STARTED');
      expect(steps).not.toContain('CLONE');
    });

    it('keeps a finished phase log when this attempt still owns a cancelled job', async () => {
      jest.mocked(claimMigrationJob).mockResolvedValue(claimed(JobStatus.IN_PROGRESS));
      const { processor, prisma, sandbox } = processorFor(new AbortController().signal, {
        status: JobStatus.IN_PROGRESS,
        runToken: 'token-1',
      });
      sandbox.run.mockImplementation(async (_id, _params, onSteps) => {
        prisma.migrationJob.findUniqueOrThrow.mockResolvedValue({
          status: JobStatus.CANCELLED,
          runToken: 'token-1',
        });
        await onSteps([{ step: 'CLONE', output: 'cloned' }]);
        return { ok: true, pullRequestUrl: '' };
      });

      await processor.process(attempt(0));

      expect(loggedSteps(prisma)).toContain('CLONE');
      expect(prisma.migrationJob.update).not.toHaveBeenCalled();
    });
  });
});
