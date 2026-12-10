import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ArrowUpRight, Lock } from "lucide-react";

import { LiveRefresh } from "@/components/live-refresh";
import { RepositoryScanButton } from "@/components/repository-scan-button";
import { SampleDataNotice } from "@/components/sample-data-notice";
import { TableSkeleton } from "@/components/skeletons";
import { Button } from "@/components/ui/button";
import { fetchRepositoryApiImpact } from "@/lib/api";
import { KIND_LABEL, PROVIDER_LABEL } from "@/lib/api-change-format";
import { getRepositories, getRepositoryApiUsage } from "@/lib/data";
import { formatDate } from "@/lib/format";
import { getSession } from "@/lib/session";

export const metadata: Metadata = { title: "Repository API usage" };

export default function RepositoryPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<TableSkeleton rows={4} />}>
      <RepositoryDetail params={params} />
    </Suspense>
  );
}

function listedValues(values: string[], dynamic: boolean): string {
  if (values.length > 0) return values.join(", ");
  return dynamic ? "Not statically resolved" : "None detected";
}

async function RepositoryDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[1-9]\d{0,18}$/.test(id)) notFound();
  const repository = (await getRepositories()).find((item) => item.githubRepoId === id);
  if (!repository) notFound();

  const session = await getSession();
  const usage = await getRepositoryApiUsage(id);
  const impact = session ? await fetchRepositoryApiImpact(session.accessToken, id) : null;
  const latest = usage?.latestScan;
  const snapshot = usage?.usageScan;
  const scanning = latest?.status === "QUEUED" || latest?.status === "IN_PROGRESS";

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-8 px-4 py-8 sm:px-8 sm:py-10">
      <LiveRefresh active={scanning} />
      <header className="flex min-w-0 flex-col gap-3">
        <Link href="/repositories" className="w-fit text-sm text-muted-foreground underline underline-offset-4">
          All repositories
        </Link>
        <h1 className="flex flex-wrap items-center gap-2 break-words font-serif text-3xl font-normal tracking-tight sm:text-4xl">
          {repository.fullName}
          {repository.private && <Lock aria-label="Private" className="size-5 text-muted-foreground" />}
        </h1>
        <p className="text-muted-foreground">API usage detected in this repository’s source code.</p>
        <div className="flex flex-wrap items-center gap-3">
          <Button asChild variant="outline" size="sm" className="w-fit">
            <Link href={`/dashboard?repo=${encodeURIComponent(repository.fullName)}`}>View migration jobs</Link>
          </Button>
          {session && <RepositoryScanButton githubRepoId={id} />}
        </div>
      </header>
      <SampleDataNotice
        returnTo={`/repositories/${id}`}
        message="Sign in with GitHub to see API usage on your own repositories."
      />
      <section aria-labelledby="scan-heading" className="flex flex-col gap-3 border bg-card p-4 sm:p-6">
        <h2 id="scan-heading" className="font-medium">
          Scan status
        </h2>
        <p>{latest ? `Latest scan: ${latest.status.replaceAll("_", " ").toLowerCase()}` : "No scans yet"}</p>
        {latest && (
          <p className="text-sm text-muted-foreground">
            Latest scan updated <time dateTime={latest.updatedAt}>{formatDate(latest.updatedAt)}</time>
          </p>
        )}
        {latest?.status === "FAILED" && (
          <p role="status" className="break-words text-sm text-status-failed">
            {latest.errorMessage || "The latest scan failed."}
          </p>
        )}
        {snapshot && usage ? (
          <p className="break-words text-sm text-muted-foreground">
            Showing {usage.usages.length} detected {usage.usages.length === 1 ? "call" : "calls"} from the last
            completed scan, finished <time dateTime={snapshot.updatedAt}>{formatDate(snapshot.updatedAt)}</time>
            {snapshot.commitSha ? (
              <>
                {" "}
                at commit <code>{snapshot.commitSha.slice(0, 12)}</code>
              </>
            ) : null}
            .{latest?.id !== snapshot.id && " The latest scan has not replaced these results."}
          </p>
        ) : scanning ? (
          <p className="text-sm text-muted-foreground">Usage will appear when the pending scan completes.</p>
        ) : (
          <p className="text-sm text-muted-foreground">
            Usage will appear after a scan completes. Push to the default branch to trigger a scan.
          </p>
        )}
      </section>
      <section aria-labelledby="usage-heading" className="flex flex-col gap-4">
        <h2 id="usage-heading" className="font-serif text-2xl">
          Detected API calls
        </h2>
        {snapshot && usage?.usages.length === 0 && (
          <p className="border border-dashed p-6 text-sm text-muted-foreground">
            No supported API calls were detected in the last completed scan.
          </p>
        )}
        {!snapshot && (
          <p className="border border-dashed p-6 text-sm text-muted-foreground">
            Run a scan to find Anthropic and OpenAI calls.
          </p>
        )}
        <ul className="grid min-w-0 gap-4">
          {usage?.usages.map((call, index) => (
            <li
              key={`${call.file}:${call.line}:${index}`}
              className="flex min-w-0 flex-col gap-3 border bg-card p-4 sm:p-6"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="label-mono">{PROVIDER_LABEL[call.provider]}</span>
                <span className="text-sm text-muted-foreground">
                  {call.style}
                  {call.method ? ` · ${call.method}` : ""}
                </span>
              </div>
              {call.dynamic && <span className="label-mono text-status-running">dynamic values</span>}
              <p className="break-all font-mono text-sm">
                {call.file}:{call.line}
              </p>
              <p className="break-all font-mono text-sm">{call.operation || "Operation unresolved"}</p>
              <dl className="grid gap-2 text-sm">
                <div>
                  <dt className="text-muted-foreground">Models</dt>
                  <dd className="break-all font-mono">{listedValues(call.modelIds, call.dynamic)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Parameters</dt>
                  <dd className="break-all font-mono">{listedValues(call.params, call.dynamic)}</dd>
                </div>
              </dl>
            </li>
          ))}
        </ul>
      </section>
      {session && (
        <section aria-labelledby="impact-heading" className="flex flex-col gap-4">
          <div className="flex items-baseline justify-between gap-3">
            <h2 id="impact-heading" className="font-serif text-2xl">
              Impacts
            </h2>
            <span className="font-mono text-sm tabular-nums text-muted-foreground">
              {impact?.impacts.length ?? 0} {impact?.impacts.length === 1 ? "change" : "changes"}
            </span>
          </div>
          {impact?.impacts.length ? (
            <ul className="grid gap-3">
              {impact.impacts.map((item) => (
                <li key={item.changeId} className="min-w-0 border bg-card p-4">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-medium">{PROVIDER_LABEL[item.provider]}</span>
                    <span className="text-muted-foreground">{KIND_LABEL[item.kind]}</span>
                    <span className={item.confidence === "confirmed" ? "text-status-completed" : "text-status-running"}>
                      {item.confidence}
                    </span>
                  </div>
                  <p className="mt-2 break-all font-mono text-sm">
                    {item.field ?? item.operation ?? "Provider behavior"}
                    {item.replacement && ` → ${item.replacement}`}
                  </p>
                  <p className="mt-3 break-all font-mono text-xs text-muted-foreground">{item.files.join(", ")}</p>
                  {item.migration && (
                    <Link
                      href={`/jobs/${item.migration.id}`}
                      className="mt-3 inline-flex items-center gap-1 text-sm text-primary hover:underline"
                    >
                      Migration {item.migration.status.toLowerCase()} <ArrowUpRight aria-hidden className="size-4" />
                    </Link>
                  )}
                  {item.migration?.pullRequestUrl && (
                    <a
                      href={item.migration.pullRequestUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="ml-4 inline-flex items-center gap-1 text-sm text-primary hover:underline"
                    >
                      Pull request <ArrowUpRight aria-hidden className="size-4" />
                    </a>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="border border-dashed p-6 text-sm text-muted-foreground">
              No confirmed provider changes currently impact this repository.
            </p>
          )}
        </section>
      )}
    </div>
  );
}
