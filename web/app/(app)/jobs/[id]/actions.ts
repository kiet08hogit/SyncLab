"use server";

import { refresh } from "next/cache";

import { ApiUnauthorizedError, cancelMigration, createMigration, fetchJob, restartMigration } from "@/lib/api";
import { getSession } from "@/lib/session";

export interface RetryJobState {
  error: string | null;
}

const SESSION_EXPIRED = "Your GitHub session expired. Sign in again to retry this migration.";

/**
 * A failed dependency job is retried by POST /migrations, which moves that
 * FAILED row back to QUEUED. A cancelled job is restarted in place and keeps
 * its earlier logs. The job is read back through the API first, so the request
 * can only act on a job the user can already see.
 */
export async function retryJob(jobId: string): Promise<RetryJobState> {
  const session = await getSession();
  if (!session) return { error: SESSION_EXPIRED };

  try {
    const job = await fetchJob(session.accessToken, jobId);
    if (!job) return { error: "This migration was not found, or you no longer have access to it." };
    // Already retried, from another tab or by a new trigger: just show where it is.
    if (job.status === "CANCELLED") {
      try {
        await restartMigration(session.accessToken, jobId);
      } catch (error) {
        if (error instanceof ApiUnauthorizedError) return { error: SESSION_EXPIRED };
        const message = error instanceof Error ? error.message : "Restart failed. Try again.";
        if (message === "Could not queue restart. Try again.") refresh();
        return { error: message };
      }
      refresh();
      return { error: null };
    }
    if (job.status !== "FAILED") {
      refresh();
      return { error: null };
    }
    if (job.kind !== "dependency" || !job.dependencyName || !job.targetVersion) {
      return { error: "Only a dependency migration can be retried from here." };
    }

    const result = await createMigration(session.accessToken, {
      repoFullName: job.repository.fullName,
      dependencyName: job.dependencyName,
      targetVersion: job.targetVersion,
    });
    if ("error" in result) return { error: result.error };
  } catch (error) {
    if (error instanceof ApiUnauthorizedError) return { error: SESSION_EXPIRED };
    return { error: "The SyncLab API could not be reached. Check that the gateway is running." };
  }

  refresh();
  return { error: null };
}

export async function cancelJob(jobId: string): Promise<RetryJobState> {
  const session = await getSession();
  if (!session) return { error: "Sign in again to cancel this migration." };
  try {
    await cancelMigration(session.accessToken, jobId);
  } catch (error) {
    if (error instanceof ApiUnauthorizedError) return { error: "Sign in again to cancel this migration." };
    return { error: error instanceof Error ? error.message : "Cancellation failed. Try again." };
  }
  refresh();
  return { error: null };
}
