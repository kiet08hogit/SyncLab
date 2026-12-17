import { Processor, WorkerHost } from '@nestjs/bullmq';
import type { Client } from 'pg';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Job, UnrecoverableError } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import { GithubTokenService } from '../github/github-token.service';
import { DockerSandboxService } from './sandbox/docker-sandbox.service';
import {
  BreakingChangeStatus,
  isMigratableKind,
  JobStatus,
  LogStep,
  MIGRATION_QUEUE,
  MigrationKind,
  type MigrationJobData,
} from '../common/constants';
import { configuration, LLM_API_KEY_ENV, type Configuration } from '../config/configuration';
import { ImpactConfidence } from '../impact/match';
import { requiredSdk } from '../impact/required-sdk';
import type { SandboxJobParams, StepLog } from './sandbox/sandbox.types';
import { buildValidationContext } from './sandbox/validation-context';
import { REMOVAL_KINDS, type RescanChange } from './sandbox/validation-context/rescan';
import { migrationBranch } from './migration-branch';
import {
  claimMigrationJob,
  ClaimAttemptError,
  type ClaimResult,
  type JobWithRepository,
} from './claim-job';

/** Mirrors BullMQ's own decision: it retries until attempts run out, unless told not to. */
function willRetry(job: Job<MigrationJobData>, error: unknown): boolean {
  const unrecoverable =
    error instanceof UnrecoverableError || (error as Error | null)?.name === 'UnrecoverableError';
  return !unrecoverable && job.attemptsMade + 1 < (job.opts.attempts ?? 1);
}

// The decorator is evaluated at module load, before ConfigService exists.
const concurrency = configuration().worker.concurrency;

@Processor(MIGRATION_QUEUE, { concurrency })
export class MigrationProcessor extends WorkerHost {
  private readonly logger = new Logger(MigrationProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sandbox: DockerSandboxService,
    private readonly githubToken: GithubTokenService,
    private readonly config: ConfigService<Configuration, true>,
  ) {
    super();
  }

  async process(job: Job<MigrationJobData>): Promise<void> {
    let entered = false;
    try {
      await this.prisma.withJobLock(job.data.jobId, async (signal, client) => {
        entered = true;
        await this.processLocked(job, signal, client);
      });
    } catch (error: unknown) {
      if (!entered) await this.failFinalBeforeCallback(job, error);
      throw error;
    }
  }

  private async processLocked(
    job: Job<MigrationJobData>,
    signal: AbortSignal,
    client: Client,
  ): Promise<void> {
    const { jobId } = job.data;

    let claimed: ClaimResult | undefined;
    let previousToken: string | null | undefined;
    let publicationReconciled = true;

    try {
      signal.throwIfAborted();
      const previous = await this.prisma.migrationJob.findUniqueOrThrow({ where: { id: jobId } });
      if ((previous.restartToken ?? null) !== (job.data.restartToken ?? null)) return;
      previousToken = previous.runToken;
      if (previous.runToken) await this.sandbox.cleanupRun(`${jobId}-${previous.runToken}`);
      signal.throwIfAborted();
      claimed = await claimMigrationJob(this.prisma, jobId, client, job.data.restartToken ?? null);
      if (claimed.kind === 'moved') return;
      if (claimed.kind === 'skipped') {
        signal.throwIfAborted();
        const url = claimed.pullRequestUrl;
        await this.insertTerminalLog(jobId, `Job is already terminal${url ? ` (${url})` : ''}.`);
        return;
      }

      const record = claimed.record;
      publicationReconciled = record.status !== JobStatus.PUBLISHING;
      signal.throwIfAborted();

      const token = await this.githubToken.getInstallationToken(record.repository.installationId);
      if (record.status === JobStatus.PUBLISHING) {
        const branch = await this.publicationBranch(record);
        const existing = await this.githubToken.findMigrationPullRequest(
          token,
          record.repository.fullName,
          branch,
        );
        signal.throwIfAborted();
        publicationReconciled = true;
        if (existing) {
          await this.prisma.migrationJob.update({
            where: { id: jobId, runToken: record.runToken, status: JobStatus.PUBLISHING },
            data: {
              status: JobStatus.COMPLETED,
              publicationPending: false,
              pullRequestUrl: existing,
              errorMessage: null,
            },
          });
          return;
        }
        // A missing pull request is not proof that publication never started.
        // Leave publication pending so cancellation stays closed through this rerun and its backoff.
      }
      const llm = this.config.get('llm', { infer: true });

      const keyEnv = LLM_API_KEY_ENV[llm.provider];

      if (!llm.apiKey) {
        throw new UnrecoverableError(
          `LLM_PROVIDER is ${llm.provider} but ${keyEnv} is not set, so the refactoring phase cannot run.`,
        );
      }

      const migration = await this.migrationFor(record);
      const params: SandboxJobParams = {
        repoUrl: job.data.repoUrl || `https://github.com/${record.repository.fullName}.git`,
        repoFullName: record.repository.fullName,
        ...migration,
        validationContext: await buildValidationContext(this.prisma, migration.migration, {
          removedChanges: await this.removedChanges(record.breakingChangeId),
        }),
        token,
        llm,
        ...(record.acceptedTestFailures?.length
          ? { acceptedTestFailures: record.acceptedTestFailures }
          : {}),
      };

      await this.insertLogsWhileOwned(jobId, record.runToken, [
        { step: LogStep.STARTED, output: `Starting migration for ${params.repoFullName}` },
      ]);

      await this.sandbox.ensureImage();

      const checkCancellation = async () => {
        signal.throwIfAborted();
        const current = await this.prisma.migrationJob.findUniqueOrThrow({ where: { id: jobId } });
        if (
          (current.status !== JobStatus.IN_PROGRESS && current.status !== JobStatus.PUBLISHING) ||
          current.runToken !== record.runToken
        )
          throw new UnrecoverableError('Migration cancelled');
      };
      await checkCancellation();
      const outcome = await this.sandbox.run(
        `${jobId}-${record.runToken}`,
        params,
        async (steps) => {
          await this.insertLogsWhileOwned(jobId, record.runToken, steps);
          await checkCancellation();
        },
        async () => {
          // The conditional update is the barrier between cancellation and publication.
          const { count } = await this.prisma.migrationJob.updateMany({
            where: {
              id: jobId,
              runToken: record.runToken,
              status: { in: [JobStatus.IN_PROGRESS, JobStatus.PUBLISHING] },
            },
            data: { status: JobStatus.PUBLISHING, publicationPending: true },
          });
          if (!count) throw new UnrecoverableError('Migration cancelled before publication');
        },
        signal,
      );

      if (!outcome.ok) {
        const message = outcome.error ?? 'sandbox run failed';

        // The catch below records the failure either way. Only a transient
        // failure earns a retry: replaying a migration the model got wrong, or
        // that its own test suite rejected, just spends the quota again.
        throw outcome.retryable ? new Error(message) : new UnrecoverableError(message);
      }

      await this.prisma.migrationJob.update({
        where: { id: jobId, runToken: record.runToken, status: JobStatus.PUBLISHING },
        data: {
          status: JobStatus.COMPLETED,
          publicationPending: false,
          pullRequestUrl: outcome.pullRequestUrl ?? null,
          errorMessage: null,
        },
      });
    } catch (error: unknown) {
      if (claimed?.kind !== 'claimed') {
        if (error instanceof ClaimAttemptError) {
          await this.fail(
            jobId,
            error.runToken,
            error.message,
            willRetry(job, error.cause),
            error.publicationUncertain,
          );
          // SQL may also have rejected before committing. This second write is
          // fenced by the old ownership and delivery generation, so only that outcome matches.
          await this.failFinalUnclaimedAttempt(job, error, signal, client, previousToken);
          throw error;
        }
        if (claimed?.kind !== 'skipped' && claimed?.kind !== 'moved') {
          await this.failFinalUnclaimedAttempt(job, error, signal, client, previousToken);
        }
        throw error;
      }
      const record = claimed.record;
      const message = error instanceof Error ? error.message : String(error);
      let current: { status: string; runToken: string | null };
      try {
        current = await this.prisma.migrationJob.findUniqueOrThrow({ where: { id: jobId } });
      } catch {
        if (!signal.aborted) {
          try {
            await failOwnedOnLock(
              client,
              jobId,
              record.runToken,
              message,
              willRetry(job, error),
              !publicationReconciled,
            );
          } catch (recordError: unknown) {
            this.logger.error(`Could not record failure for job ${jobId}: ${String(recordError)}`);
          }
        }
        throw error;
      }
      if (
        (current.status !== JobStatus.IN_PROGRESS && current.status !== JobStatus.PUBLISHING) ||
        current.runToken !== record.runToken
      ) {
        if (signal.aborted) throw error;
        return;
      }
      await this.fail(
        jobId,
        record.runToken,
        message,
        willRetry(job, error),
        !publicationReconciled,
      );
      throw error;
    }
  }

  private async publicationBranch(record: JobWithRepository): Promise<string> {
    if (record.kind === MigrationKind.DEPENDENCY) return migrationBranch(record);
    const change = await this.prisma.breakingChange.findUniqueOrThrow({
      where: { id: record.breakingChangeId! },
      include: { provider: true },
    });
    return migrationBranch(record, change);
  }

  /**
   * An API change is read again here rather than when it was queued: it may
   * have been dismissed since, and its impact's files follow the latest scan.
   */
  private async migrationFor(
    record: JobWithRepository,
  ): Promise<Pick<SandboxJobParams, 'migration' | 'branchName'>> {
    if (record.kind === MigrationKind.DEPENDENCY) {
      if (!record.dependencyName || !record.targetVersion) {
        throw new UnrecoverableError(`Dependency job ${record.id} has no dependency or version`);
      }
      return {
        migration: {
          kind: 'dependency',
          dependencyName: record.dependencyName,
          targetVersion: record.targetVersion,
        },
        branchName: migrationBranch(record),
      };
    }

    const change = record.breakingChangeId
      ? await this.prisma.breakingChange.findUnique({
          where: { id: record.breakingChangeId },
          include: { provider: true, snapshot: { include: { source: true } } },
        })
      : null;
    if (!change || change.status !== BreakingChangeStatus.CONFIRMED) {
      throw new UnrecoverableError(
        'The breaking change is no longer confirmed, so there is nothing to migrate.',
      );
    }
    if (!isMigratableKind(change.kind)) {
      throw new UnrecoverableError(`A ${change.kind} change is reported, never migrated.`);
    }

    const impact = await this.prisma.apiImpact.findUnique({
      where: {
        breakingChangeId_repositoryId: {
          breakingChangeId: change.id,
          repositoryId: record.repositoryId,
        },
      },
    });
    if (impact?.confidence !== ImpactConfidence.CONFIRMED || impact.files.length === 0) {
      throw new UnrecoverableError(
        `The latest scan of ${record.repository.fullName} no longer confirms this change affects it.`,
      );
    }

    if (
      (record.dependencyName && !record.targetVersion) ||
      (!record.dependencyName && record.targetVersion)
    ) {
      throw new UnrecoverableError(
        'An API change that names an SDK needs both the package and the version.',
      );
    }
    const inferredSdk = requiredSdk({
      provider: change.provider.slug,
      sourceKind: change.snapshot.source.kind,
      section: change.section,
    });
    const sdkName = record.dependencyName ?? inferredSdk?.name;
    const sdkVersion = record.targetVersion ?? inferredSdk?.version;
    return {
      migration: {
        kind: 'api_change',
        ...(sdkName && sdkVersion ? { sdk: { name: sdkName, version: sdkVersion } } : {}),
        change: {
          provider: change.provider.slug,
          kind: change.kind,
          operation: change.operation,
          field: change.field,
          replacement: change.replacement,
          effectiveAt: change.effectiveAt?.toISOString().slice(0, 10) ?? null,
          evidence: change.evidence,
          sourceUrl: change.snapshot.source.url,
        },
        files: impact.files,
      },
      branchName: migrationBranch(record, change),
    };
  }

  /** Every confirmed retirement or removal except the change being migrated. */
  private async removedChanges(migratingChangeId: string | null): Promise<RescanChange[]> {
    const changes = await this.prisma.breakingChange.findMany({
      where: {
        status: BreakingChangeStatus.CONFIRMED,
        kind: { in: [...REMOVAL_KINDS] },
        ...(migratingChangeId ? { id: { not: migratingChangeId } } : {}),
      },
      orderBy: { id: 'asc' },
      select: { kind: true, operation: true, field: true, provider: { select: { slug: true } } },
    });
    return changes.map((change) => ({
      provider: change.provider.slug,
      kind: change.kind,
      operation: change.operation,
      field: change.field,
    }));
  }

  private async insertLogsWhileOwned(
    jobId: string,
    runToken: string | null,
    steps: StepLog[],
  ): Promise<void> {
    for (const step of steps) {
      const output =
        step.exitCode === undefined ? step.output : `[exit ${step.exitCode}]\n${step.output}`;
      await this.prisma.$executeRaw`
        INSERT INTO execution_logs (job_id, step, output)
        SELECT id, ${step.step}, ${output}
        FROM migration_jobs
        WHERE id = ${jobId}::uuid
          AND run_token IS NOT DISTINCT FROM ${runToken ?? null}::uuid
        FOR UPDATE
      `;
    }
  }

  private async insertTerminalLog(jobId: string, output: string): Promise<void> {
    await this.prisma.$executeRaw`
      INSERT INTO execution_logs (job_id, step, output)
      SELECT id, ${LogStep.SKIPPED}, ${output}
      FROM migration_jobs
      WHERE id = ${jobId}::uuid
        AND status IN (${JobStatus.COMPLETED}, ${JobStatus.CANCELLED})
      FOR UPDATE
    `;
  }

  /**
   * Tolerates its own failure: the thrown error must reach BullMQ so the job
   * retries, even if writing the failure state did not work.
   *
   * A job BullMQ is about to retry stays QUEUED. Marking it FAILED during the
   * backoff would let a new trigger re-queue it, and the trigger's run and the
   * retry would then both execute.
   */
  private async fail(
    jobId: string,
    runToken: string | null,
    message: string,
    retrying: boolean,
    publicationUncertain = false,
  ): Promise<void> {
    const status = retrying
      ? publicationUncertain
        ? JobStatus.PUBLISHING
        : JobStatus.QUEUED
      : JobStatus.FAILED;
    try {
      await this.prisma.$executeRaw`
        WITH updated AS (
          UPDATE migration_jobs
          SET status = ${status}, error_message = ${message}, updated_at = now()
          WHERE id = ${jobId}::uuid
            AND run_token IS NOT DISTINCT FROM ${runToken ?? null}::uuid
            AND status IN (${JobStatus.IN_PROGRESS}, ${JobStatus.PUBLISHING})
          RETURNING id
        )
        INSERT INTO execution_logs (job_id, step, output)
        SELECT id, ${LogStep.FAILED}, ${message}
        FROM updated
      `;
    } catch (error: unknown) {
      this.logger.error(`Could not record failure for job ${jobId}: ${String(error)}`);
    }
  }

  /** A final attempt that never entered the lock callback. Write only while this connection holds the lock. */
  private async failFinalBeforeCallback(job: Job<MigrationJobData>, error: unknown): Promise<void> {
    if (willRetry(job, error)) return;
    const message = error instanceof Error ? error.message : String(error);
    try {
      await this.prisma.withJobTryLock(job.data.jobId, async (signal, client) => {
        signal.throwIfAborted();
        await failFinalOnLock(client, job.data.jobId, job.data.restartToken ?? null, message);
      });
    } catch (recordError: unknown) {
      this.logger.error(
        `Could not record failure for job ${job.data.jobId}: ${String(recordError)}`,
      );
    }
  }

  private async failFinalUnclaimedAttempt(
    job: Job<MigrationJobData>,
    error: unknown,
    signal: AbortSignal,
    client: Client,
    previousToken: string | null | undefined,
  ): Promise<void> {
    if (willRetry(job, error)) return;
    // The session is already dead. A missing token is not ownership, and a pool
    // write would mark the row FAILED after the lock is gone.
    if (signal.aborted && (previousToken === undefined || previousToken === null)) return;
    const message = error instanceof Error ? error.message : String(error);
    try {
      const runToken = previousToken;
      const restartToken = job.data.restartToken ?? null;
      if (runToken !== undefined) {
        await this.prisma.$executeRaw`
          WITH updated AS (
            UPDATE migration_jobs
            SET status = ${JobStatus.FAILED}, error_message = ${message}, updated_at = now()
            WHERE id = ${job.data.jobId}::uuid
              AND restart_token IS NOT DISTINCT FROM ${restartToken}::uuid
              AND status IN (${JobStatus.QUEUED}, ${JobStatus.IN_PROGRESS}, ${JobStatus.PUBLISHING})
              AND run_token IS NOT DISTINCT FROM ${runToken}::uuid
            RETURNING id
          )
          INSERT INTO execution_logs (job_id, step, output)
          SELECT id, ${LogStep.FAILED}, ${message}
          FROM updated
        `;
      } else {
        await failFinalOnLock(client, job.data.jobId, restartToken, message);
      }
    } catch (recordError: unknown) {
      this.logger.error(
        `Could not record failure for job ${job.data.jobId}: ${String(recordError)}`,
      );
    }
  }
}

async function failOwnedOnLock(
  client: Client,
  jobId: string,
  runToken: string | null,
  message: string,
  retrying: boolean,
  publicationUncertain: boolean,
): Promise<void> {
  const status = retrying
    ? publicationUncertain
      ? JobStatus.PUBLISHING
      : JobStatus.QUEUED
    : JobStatus.FAILED;
  await client.query(
    `
    WITH updated AS (
      UPDATE migration_jobs
      SET status = $1, error_message = $2, updated_at = now()
      WHERE id = $3::uuid
        AND run_token IS NOT DISTINCT FROM $4::uuid
        AND status IN ($5, $6)
      RETURNING id
    )
    INSERT INTO execution_logs (job_id, step, output)
    SELECT id, $7, $2
    FROM updated
    `,
    [status, message, jobId, runToken, JobStatus.IN_PROGRESS, JobStatus.PUBLISHING, LogStep.FAILED],
  );
}

async function failFinalOnLock(
  client: Client,
  jobId: string,
  restartToken: string | null,
  message: string,
): Promise<void> {
  await client.query(
    `
    WITH updated AS (
      UPDATE migration_jobs
      SET status = $1, error_message = $2, updated_at = now()
      WHERE id = $3::uuid
        AND restart_token IS NOT DISTINCT FROM $4::uuid
        AND status IN ($5, $6, $7)
      RETURNING id
    )
    INSERT INTO execution_logs (job_id, step, output)
    SELECT id, $8, $2
    FROM updated
    `,
    [
      JobStatus.FAILED,
      message,
      jobId,
      restartToken,
      JobStatus.QUEUED,
      JobStatus.IN_PROGRESS,
      JobStatus.PUBLISHING,
      LogStep.FAILED,
    ],
  );
}
