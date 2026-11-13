import { Suspense } from "react";
import Link from "next/link";
import { ArrowLeft, GitPullRequestArrow, Plus, Search, SearchX, X } from "lucide-react";

import { JobsTable } from "@/components/jobs-table";
import { LiveRefresh } from "@/components/live-refresh";
import { RunningJobs } from "@/components/running-jobs";
import { SampleDataNotice } from "@/components/sample-data-notice";
import { OverviewSkeleton } from "@/components/skeletons";
import { StatusFilter } from "@/components/status-filter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getJobs, getStatusCounts } from "@/lib/data";
import { JOB_STATUSES, type JobStatus } from "@/lib/types";

function first(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

export default function MigrationsPage({ searchParams }: PageProps<"/dashboard">) {
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-8 px-4 py-8 sm:px-8 sm:py-10">
      <Link
        href="/"
        className="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeft aria-hidden className="size-4" />
        Previous
      </Link>
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex flex-col gap-2">
          <h1 className="font-serif text-3xl font-normal tracking-tight sm:text-4xl">Migrations</h1>
          <p className="max-w-2xl text-pretty text-muted-foreground">
            Every Dependabot or Renovate update SyncLab picks up, and every migration you start by hand, becomes a job:
            cloned, upgraded, refactored, tested in a sandbox, and opened as a pull request.
          </p>
        </div>
        <Button asChild size="lg" className="h-10 w-fit shrink-0 px-4">
          <Link href="/migrations/new">
            <Plus aria-hidden />
            New migration
          </Link>
        </Button>
      </header>
      <Suspense fallback={<OverviewSkeleton />}>
        <Overview searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Overview({ searchParams }: Pick<PageProps<"/dashboard">, "searchParams">) {
  const params = await searchParams;
  const statusParam = first(params.status);
  const status = JOB_STATUSES.find((value) => value === statusParam);
  const repository = first(params.repo) || undefined;
  const query = first(params.q)?.trim() || undefined;

  const rawPage = Number(first(params.page) ?? 1);
  const page = Number.isSafeInteger(rawPage) && rawPage > 0 && rawPage <= 40_000 ? rawPage : 1;
  const pageSize = 25;
  const [rows, counts, inProgress, publishing] = await Promise.all([
    getJobs({ status, repository, query, limit: pageSize + 1, offset: (page - 1) * pageSize }),
    getStatusCounts(),
    getJobs({ status: "IN_PROGRESS" }),
    getJobs({ status: "PUBLISHING" }),
  ]);
  const running = [...inProgress, ...publishing].sort(
    (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
  );

  const jobs = rows.slice(0, pageSize);
  const hasNext = rows.length > pageSize;
  const hrefFor = (next: { status?: JobStatus; repo?: string; q?: string; page?: number }) => {
    const search = new URLSearchParams();
    if (next.page && next.page > 1) search.set("page", String(next.page));
    if (next.status) search.set("status", next.status);
    if (next.repo) search.set("repo", next.repo);
    if (next.q) search.set("q", next.q);
    const value = search.toString();
    return value ? `/dashboard?${value}` : "/dashboard";
  };

  const filtered = Boolean(status || repository || query);

  return (
    <>
      <SampleDataNotice returnTo="/dashboard" />
      {/* Queued jobs count too, so a job a worker picks up appears in Running now. */}
      <LiveRefresh active={!filtered && counts.QUEUED + counts.IN_PROGRESS + counts.PUBLISHING > 0} />
      <StatusFilter
        counts={counts}
        active={status}
        hrefFor={(next) => hrefFor({ status: next, repo: repository, q: query })}
      />

      {!filtered && running.length > 0 && <RunningJobs jobs={running} />}

      <section aria-labelledby="jobs-heading" className="flex flex-col gap-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="jobs-heading" className="label-mono text-muted-foreground">
              {filtered ? `Matching jobs` : "All jobs"}
            </h2>
            {repository && (
              <Link
                href={hrefFor({ status, q: query })}
                className="inline-flex h-7 items-center gap-1 border bg-secondary px-2 text-xs text-secondary-foreground hover:bg-accent"
              >
                {repository}
                <X aria-hidden className="size-3" />
                <span className="sr-only">Clear repository filter</span>
              </Link>
            )}
          </div>
          <form action="/dashboard" role="search" className="relative w-full sm:w-72">
            {status && <input type="hidden" name="status" value={status} />}
            {repository && <input type="hidden" name="repo" value={repository} />}
            <label htmlFor="job-search" className="sr-only">
              Search jobs
            </label>
            <Search
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              id="job-search"
              name="q"
              type="search"
              defaultValue={query}
              placeholder="Package, version, or repository"
              className="h-10 pl-9"
            />
          </form>
        </div>

        {jobs.length > 0 ? (
          <JobsTable jobs={jobs} />
        ) : !filtered ? (
          <div className="flex flex-col items-center gap-3 border border-dashed px-6 py-16 text-center">
            <GitPullRequestArrow aria-hidden className="size-6 text-muted-foreground" />
            <div className="flex flex-col gap-1">
              <p className="font-medium">No migrations yet</p>
              <p className="max-w-md text-sm text-pretty text-muted-foreground">
                SyncLab starts one when Dependabot or Renovate opens an npm update on one of your repositories. You can
                also start one yourself.
              </p>
            </div>
            <Button asChild size="sm">
              <Link href="/migrations/new">
                <Plus aria-hidden />
                New migration
              </Link>
            </Button>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-3 border border-dashed px-6 py-16 text-center">
            <SearchX aria-hidden className="size-6 text-muted-foreground" />
            <div className="flex flex-col gap-1">
              <p className="font-medium">No jobs match these filters</p>
              <p className="text-sm text-muted-foreground">Try another status, or clear the search to see every job.</p>
            </div>
            <Button asChild variant="outline" size="sm">
              <Link href="/dashboard">Clear filters</Link>
            </Button>
          </div>
        )}
        {(page > 1 || hasNext) && <nav aria-label="Job pages" className="flex items-center justify-between gap-4">
          {page > 1 ? <Button asChild variant="outline"><Link href={hrefFor({ status, repo: repository, q: query, page: page - 1 })}>Previous page</Link></Button> : <span />}
          <span className="text-sm text-muted-foreground">Page {page}</span>
          {hasNext ? <Button asChild variant="outline"><Link href={hrefFor({ status, repo: repository, q: query, page: page + 1 })}>Next page</Link></Button> : <span />}
        </nav>}
      </section>
    </>
  );
}
