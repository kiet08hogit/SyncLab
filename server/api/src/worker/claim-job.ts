import type { Client, QueryResult } from 'pg';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { JobStatus } from '../common/constants';
import type { PrismaService } from '../prisma/prisma.service';

export type JobWithRepository = Prisma.MigrationJobGetPayload<{
  include: { repository: true };
}>;

export type ClaimResult =
  | { kind: 'claimed'; record: JobWithRepository }
  | { kind: 'skipped'; pullRequestUrl: string | null }
  | { kind: 'moved' };

/** Ownership may have committed even when the following read or session response fails. */
export class ClaimAttemptError extends Error {
  constructor(
    public readonly runToken: string,
    public readonly publicationUncertain: boolean,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

/**
 * Claims on the advisory-lock session so ownership cannot outlive that session.
 * Terminal jobs are skipped; pending publication is preserved for reconciliation.
 */
export async function claimMigrationJob(
  prisma: PrismaService,
  jobId: string,
  lockConnection: Client,
  restartToken: string | null = null,
): Promise<ClaimResult> {
  // Ownership rotates on the lock-holding session: a terminated session cannot
  // later commit a delayed claim over the replacement owner's token.
  const token = randomUUID();
  let result: QueryResult<{ run_token: string; status: string; publication_pending: boolean }>;
  try {
    result = await lockConnection.query<{
      run_token: string;
      status: string;
      publication_pending: boolean;
    }>(
      `
      UPDATE migration_jobs
      SET status = CASE WHEN publication_pending THEN 'PUBLISHING' ELSE 'IN_PROGRESS' END,
          run_token = $2::uuid, attempts_started = attempts_started + 1,
          error_message = NULL, updated_at = now()
      WHERE id = $1::uuid AND status NOT IN ('COMPLETED', 'CANCELLED')
        AND restart_token IS NOT DISTINCT FROM $3::uuid
      RETURNING run_token, status, publication_pending
    `,
      [jobId, token, restartToken],
    );
  } catch (error) {
    let publicationUncertain = false;
    try {
      const row = await prisma.migrationJob.findUnique({
        where: { id: jobId },
        select: { runToken: true, publicationPending: true },
      });
      publicationUncertain = !!row && row.runToken === token && row.publicationPending === true;
    } catch {
      publicationUncertain = false;
    }
    throw new ClaimAttemptError(token, publicationUncertain, error);
  }
  let record: JobWithRepository;
  try {
    record = await prisma.migrationJob.findUniqueOrThrow({
      where: { id: jobId },
      include: { repository: true },
    });
  } catch (error) {
    if (result.rowCount)
      throw new ClaimAttemptError(token, result.rows[0]?.publication_pending === true, error);
    throw error;
  }
  if (!result.rowCount) {
    if (record.status === JobStatus.COMPLETED || record.status === JobStatus.CANCELLED) {
      return { kind: 'skipped', pullRequestUrl: record.pullRequestUrl };
    }
    return { kind: 'moved' };
  }
  if (record.runToken !== token) throw new Error('Migration attempt was superseded');
  return { kind: 'claimed', record };
}
