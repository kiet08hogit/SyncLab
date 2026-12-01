import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("@/lib/api", () => {
  class ApiUnauthorizedError extends Error {}
  return {
    ApiUnauthorizedError,
    cancelMigration: vi.fn(),
    createMigration: vi.fn(),
    fetchJob: vi.fn(),
    restartMigration: vi.fn(),
  };
});

import { refresh } from "next/cache";
import { ApiUnauthorizedError, fetchJob, restartMigration } from "@/lib/api";
import { getSession } from "@/lib/session";
import { retryJob } from "@/app/(app)/jobs/[id]/actions";

const cancelled = {
  status: "CANCELLED",
  kind: "dependency",
  dependencyName: "widgets",
  targetVersion: "2.0.0",
  repository: { fullName: "acme/widgets" },
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getSession).mockResolvedValue({ accessToken: "token" } as never);
  vi.mocked(fetchJob).mockResolvedValue(cancelled as never);
});

describe("retryJob restart", () => {
  it("restarts a cancelled job and refreshes the page", async () => {
    vi.mocked(restartMigration).mockResolvedValue(undefined);
    await expect(retryJob("job-1")).resolves.toEqual({ error: null });
    expect(restartMigration).toHaveBeenCalledWith("token", "job-1");
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("shows the API message when restart is refused", async () => {
    vi.mocked(restartMigration).mockRejectedValue(
      new Error("Only a cancelled migration can be restarted."),
    );
    await expect(retryJob("job-1")).resolves.toEqual({
      error: "Only a cancelled migration can be restarted.",
    });
    expect(refresh).not.toHaveBeenCalled();
  });

  it("shows the stored queue error and refreshes the cancelled job", async () => {
    vi.mocked(restartMigration).mockRejectedValue(new Error("Could not queue restart. Try again."));
    await expect(retryJob("job-1")).resolves.toEqual({ error: "Could not queue restart. Try again." });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("asks for a new session when restart is unauthorized", async () => {
    vi.mocked(restartMigration).mockRejectedValue(new ApiUnauthorizedError("unauthorized"));
    await expect(retryJob("job-1")).resolves.toEqual({
      error: "Your GitHub session expired. Sign in again to retry this migration.",
    });
    expect(refresh).not.toHaveBeenCalled();
  });

  it("still reports an unreachable gateway when the job cannot be loaded", async () => {
    vi.mocked(fetchJob).mockRejectedValue(new Error("connect ECONNREFUSED"));
    await expect(retryJob("job-1")).resolves.toEqual({
      error: "The SyncLab API could not be reached. Check that the gateway is running.",
    });
    expect(restartMigration).not.toHaveBeenCalled();
  });
});
