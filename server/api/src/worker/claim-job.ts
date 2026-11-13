import type { Client } from 'pg';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { JobStatus } from '../common/constants';
import type { PrismaService } from '../prisma/prisma.service';

export type JobWithRepository = Prisma.MigrationJobGetPayload<{
  include: { repository: true };
}>;

export type ClaimResult =
  | { kind: 'claimed'; record: JobWithRepository }
  | { kind: 'skipped'; pullRequestUrl: string | null };

/**
 * Takes a row lock so two workers cannot start the same migration. A job that
 * already produced a pull request is left alone; anything else is marked
 * IN_PROGRESS for this attempt.
 */
export async function claimMigrationJob(
  prisma: PrismaService,
  jobId: string,
  lockConnection?: Client,
): Promise<ClaimResult> {
  if (lockConnection) {
    // Ownership rotates on the lock-holding session: a terminated session cannot
    // later commit a delayed claim over the replacement owner's token.
    const token = randomUUID();
    const result = await lockConnection.query<{ run_token: string }>(
      `
      UPDATE migration_jobs
      SET status = CASE WHEN status = 'PUBLISHING' OR publication_pending THEN 'PUBLISHING' ELSE 'IN_PROGRESS' END,
          run_token = $2::uuid, attempts_started = attempts_started + 1,
          error_message = NULL, updated_at = now()
      WHERE id = $1::uuid AND status NOT IN ('COMPLETED', 'CANCELLED')
      RETURNING run_token
    `,
      [jobId, token],
    );
    const record = await prisma.migrationJob.findUniqueOrThrow({
      where: { id: jobId },
      include: { repository: true },
    });
    if (!result.rowCount) return { kind: 'skipped', pullRequestUrl: record.pullRequestUrl };
    if (record.runToken !== token) throw new Error('Migration attempt was superseded');
    return { kind: 'claimed', record };
  }
  return prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<
      Array<{ status: string; pull_request_url: string | null; publication_pending: boolean }>
    >`
      SELECT status, pull_request_url, publication_pending
      FROM migration_jobs
      WHERE id = ${jobId}::uuid
      FOR UPDATE
    `;

    const row = locked[0];
    if (!row) {
      throw new Error(`MigrationJob ${jobId} no longer exists`);
    }

    if (row.status === JobStatus.COMPLETED || row.status === JobStatus.CANCELLED) {
      return { kind: 'skipped', pullRequestUrl: row.pull_request_url };
    }

    await tx.migrationJob.update({
      where: { id: jobId },
      data: {
        status:
          row.status === JobStatus.PUBLISHING || row.publication_pending
            ? JobStatus.PUBLISHING
            : JobStatus.IN_PROGRESS,
        errorMessage: null,
        runToken: randomUUID(),
        attemptsStarted: { increment: 1 },
      },
    });

    const record = await tx.migrationJob.findUniqueOrThrow({
      where: { id: jobId },
      include: { repository: true },
    });

    return { kind: 'claimed', record };
  });
}
