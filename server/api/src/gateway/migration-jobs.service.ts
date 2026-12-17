import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  JobStatus,
  MIGRATION_JOB_NAME,
  MIGRATION_JOB_OPTIONS,
  MIGRATION_QUEUE,
  MigrationKind,
  type MigrationJobData,
} from '../common/constants';

import type { Caller } from './api-auth.guard';

const UNIQUE_CONSTRAINT_VIOLATION = 'P2002';
const RESTART_QUEUE_FAILURE = 'Could not queue restart. Try again.';

export interface EnqueueMigrationInput {
  githubRepoId: bigint;
  fullName: string;
  installationId: bigint;
  repoUrl: string;
  dependencyName: string;
  targetVersion: string;
  /** Set only when the caller sent the field. A retry that omits it keeps the stored titles. */
  acceptedTestFailures?: string[];
}

export interface EnqueueMigrationResult {
  id: string;
  status: string;
  queued: boolean;
}

/**
 * Shared by the pull request webhook and the manual trigger, so both deduplicate
 * and retry a migration the same way.
 */
@Injectable()
export class MigrationJobsService {
  private readonly logger = new Logger(MigrationJobsService.name);

  constructor(
    @InjectQueue(MIGRATION_QUEUE) private readonly migrationQueue: Queue,
    private readonly prisma: PrismaService,
  ) {}

  async cancel(caller: Caller, id: string) {
    return this.prisma.$transaction(async (tx) => {
      const where = {
        id,
        repository:
          caller.kind === 'service'
            ? {}
            : {
                githubRepoId: {
                  in: [...caller.repositories.values()]
                    .filter((repo) => repo.canManageJobs)
                    .map((repo) => repo.githubRepoId),
                },
              },
      };
      const { count } = await tx.migrationJob.updateMany({
        where: {
          ...where,
          status: { in: [JobStatus.QUEUED, JobStatus.IN_PROGRESS] },
          publicationPending: false,
        },
        data: { status: JobStatus.CANCELLED, errorMessage: null },
      });
      const job = await tx.migrationJob.findFirst({ where });
      if (!job) throw new NotFoundException(`Migration job ${id} was not found`);
      if (!count && job.status !== JobStatus.CANCELLED) {
        throw new ConflictException(
          'This job has finished or is publishing and can no longer be cancelled.',
        );
      }
      if (count)
        await tx.executionLog.create({
          data: {
            jobId: id,
            step: 'CANCELLED',
            output:
              'Cancellation requested. An active sandbox phase finishes before cleanup; no further phases will start.',
          },
        });
      return { id, status: job.status };
    });
  }

  /** Only an explicit user action restarts cancellation; automatic triggers remain deduplicated. */
  async restart(caller: Caller, id: string) {
    const restartToken = randomUUID();
    const where = {
      id,
      repository:
        caller.kind === 'service'
          ? {}
          : {
              githubRepoId: {
                in: [...caller.repositories.values()]
                  .filter((repo) => repo.canManageJobs)
                  .map((repo) => repo.githubRepoId),
              },
            },
    };
    const result = await this.prisma.$transaction(async (tx) => {
      const job = await tx.migrationJob.findFirst({ where, include: { repository: true } });
      if (!job) throw new NotFoundException(`Migration job ${id} was not found`);
      if (job.status === JobStatus.QUEUED || job.status === JobStatus.IN_PROGRESS)
        return { job, queued: false };
      if (job.status !== JobStatus.CANCELLED || job.publicationPending)
        throw new ConflictException('Only a cancelled migration can be restarted.');
      const { count } = await tx.migrationJob.updateMany({
        where: { ...where, status: JobStatus.CANCELLED, publicationPending: false },
        // QUEUED invalidates active work; retain its token so a replacement can clean up orphan phases.
        data: { status: JobStatus.QUEUED, errorMessage: null, restartToken },
      });
      const current = count
        ? job
        : await tx.migrationJob.findFirstOrThrow({ where, include: { repository: true } });
      return { job: current, queued: count > 0 };
    });
    if (result.queued) {
      try {
        await this.migrationQueue.add(
          MIGRATION_JOB_NAME,
          {
            jobId: id,
            repoUrl: `https://github.com/${result.job.repository.fullName}.git`,
            restartToken,
          },
          MIGRATION_JOB_OPTIONS,
        );
      } catch (error: unknown) {
        await this.prisma.migrationJob.updateMany({
          where: { id, status: JobStatus.QUEUED, restartToken },
          data: {
            status: JobStatus.CANCELLED,
            errorMessage: RESTART_QUEUE_FAILURE,
          },
        });
        this.logger.error(`Could not queue restart for job ${id}: ${String(error)}`);
        throw new HttpException(RESTART_QUEUE_FAILURE, HttpStatus.INTERNAL_SERVER_ERROR);
      }
      try {
        await this.prisma.$executeRaw`
          INSERT INTO execution_logs (job_id, step, output)
          SELECT id, ${'RESTARTED'}, ${'Migration manually restarted. Earlier attempts remain in this history.'}
          FROM migration_jobs
          WHERE id = ${id}::uuid
            AND status IN (${JobStatus.QUEUED}, ${JobStatus.IN_PROGRESS}, ${JobStatus.PUBLISHING})
            AND restart_token IS NOT DISTINCT FROM ${restartToken}::uuid
          FOR UPDATE
        `;
      } catch (error: unknown) {
        this.logger.error(`Could not record restart for job ${id}: ${String(error)}`);
      }
    }
    return {
      id,
      status: result.queued ? JobStatus.QUEUED : result.job.status,
      queued: result.queued,
    };
  }

  async enqueue(input: EnqueueMigrationInput): Promise<EnqueueMigrationResult> {
    const repo = await this.prisma.repository.upsert({
      where: { githubRepoId: input.githubRepoId },
      create: {
        githubRepoId: input.githubRepoId,
        fullName: input.fullName,
        installationId: input.installationId,
      },
      update: {
        fullName: input.fullName,
        installationId: input.installationId,
      },
    });

    const { job, isNew } = await this.findOrCreateJob(
      repo.id,
      input.dependencyName,
      input.targetVersion,
      input.acceptedTestFailures,
    );

    // A redelivered webhook must not open a second pull request, but a job that
    // previously failed is worth another attempt.
    if (!isNew && job.status !== JobStatus.FAILED) {
      this.logger.log(`Job ${job.id} is already ${job.status}, not re-queueing`);
      return { id: job.id, status: job.status, queued: false };
    }

    // Moving FAILED back to QUEUED is the claim on the retry. Only the trigger
    // whose conditional update lands queues a run; one that loses the race to
    // a concurrent trigger sees the row is no longer FAILED and stops.
    if (!isNew) {
      const { count } = await this.prisma.migrationJob.updateMany({
        where: { id: job.id, status: JobStatus.FAILED },
        data: {
          status: JobStatus.QUEUED,
          errorMessage: null,
          ...(input.acceptedTestFailures !== undefined
            ? { acceptedTestFailures: input.acceptedTestFailures }
            : {}),
        },
      });

      if (count === 0) {
        const current = await this.prisma.migrationJob.findUniqueOrThrow({
          where: { id: job.id },
        });
        this.logger.log(`Job ${job.id} was re-queued by another trigger, not re-queueing`);
        return { id: job.id, status: current.status, queued: false };
      }
    }

    const jobData: MigrationJobData = {
      jobId: job.id,
      ...(job.restartToken ? { restartToken: job.restartToken } : {}),
      repoUrl: input.repoUrl,
    };

    // No explicit BullMQ jobId: the database unique constraint already
    // deduplicates, and a retained id would block re-queueing a failed job.
    try {
      await this.migrationQueue.add(MIGRATION_JOB_NAME, jobData, MIGRATION_JOB_OPTIONS);
    } catch (error: unknown) {
      // A row left QUEUED with nothing in the queue would make every later
      // trigger skip it, so mark it FAILED to keep it retryable.
      await this.prisma.migrationJob.updateMany({
        where: { id: job.id, status: JobStatus.QUEUED, restartToken: job.restartToken ?? null },
        data: { status: JobStatus.FAILED, errorMessage: `Could not queue job: ${String(error)}` },
      });
      throw error;
    }

    return { id: job.id, status: JobStatus.QUEUED, queued: true };
  }

  /**
   * Relies on the unique constraint rather than a read-then-write, so two
   * concurrent deliveries of the same update cannot both create a job.
   */
  private async findOrCreateJob(
    repositoryId: string,
    dependencyName: string,
    targetVersion: string,
    acceptedTestFailures: string[] | undefined,
  ) {
    try {
      const job = await this.prisma.migrationJob.create({
        data: {
          repositoryId,
          dependencyName,
          targetVersion,
          status: JobStatus.QUEUED,
          ...(acceptedTestFailures !== undefined ? { acceptedTestFailures } : {}),
        },
      });
      return { job, isNew: true };
    } catch (error: unknown) {
      const isDuplicate =
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === UNIQUE_CONSTRAINT_VIOLATION;

      if (!isDuplicate) {
        throw error;
      }

      const job = await this.prisma.migrationJob.findFirstOrThrow({
        where: {
          kind: MigrationKind.DEPENDENCY,
          repositoryId,
          dependencyName,
          targetVersion,
        },
      });
      return { job, isNew: false };
    }
  }
}
