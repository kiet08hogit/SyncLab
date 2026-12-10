"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, CheckCircle2, CircleX, Clock3, GitPullRequest, Search, LoaderCircle, Pause, Play } from "lucide-react";
import { IconBrandAws, IconBrandNextjs, IconBrandNpm, IconBrandOpenai, IconBrandReact, IconBrandStripe, IconBrandTwilio } from "@tabler/icons-react";
import { Terminal } from "@/components/ui/terminal";
import { ClaudeMark, SalesforceMark } from "./brand-marks";
import styles from "./migration-workflow.module.css";

/** Illustrative jobs. The board cycles through them without stopping. */
const TASKS = [
  { name: "gpt-4o -> gpt-4.1", repo: "acme/api", trigger: "API change" },
  { name: "openai 4 -> 5", repo: "acme/web", trigger: "Dependabot" },
  { name: "zod 3 -> 4", repo: "acme/assistant", trigger: "Renovate" },
  { name: "stripe 17 -> 18", repo: "acme/payments", trigger: "Dependabot" },
  { name: "next 15 -> 16", repo: "acme/web", trigger: "POST" },
  { name: "axios 0.x -> 1.x", repo: "acme/worker", trigger: "Renovate" },
  { name: "gpt-4o-mini -> gpt-4.1-mini", repo: "acme/assistant", trigger: "API change" },
  { name: "lodash 3 -> 4", repo: "acme/search", trigger: "Dependabot" },
  { name: "express 4 -> 5", repo: "acme/api", trigger: "Renovate" },
  { name: "/v1/completions removed", repo: "acme/chat", trigger: "API change" },
  { name: "react 18 -> 19", repo: "acme/web", trigger: "POST" },
  { name: "eslint 8 -> 9", repo: "acme/worker", trigger: "Renovate" },
  { name: "@anthropic-ai/sdk upgrade", repo: "acme/chat", trigger: "Dependabot" },
  { name: "uuid 9 -> 11", repo: "acme/payments", trigger: "Dependabot" },
  { name: "max_tokens renamed", repo: "acme/assistant", trigger: "API change" },
  { name: "vitest 2 -> 3", repo: "acme/dashboard", trigger: "Renovate" },
  { name: "prisma 5 -> 6", repo: "acme/api", trigger: "Dependabot" },
  { name: "date-fns 3 -> 4", repo: "acme/analytics", trigger: "POST" },
  { name: "tailwindcss 3 -> 4", repo: "acme/web", trigger: "Renovate" },
  { name: "openai 5 -> 6", repo: "acme/chat", trigger: "Dependabot" },
  { name: "chalk 4 -> 5", repo: "acme/worker", trigger: "Renovate" },
] as const;

/** Job k is queued until tick k, executes for two ticks, then completes. */
const RUN_TICKS = 2;
const VISIBLE_ROWS = 5;
const TICK_MS = 1400;
const statuses = {
  queued: { label: "Queued", icon: Clock3 },
  executing: { label: "Executing", icon: LoaderCircle },
  completed: { label: "Completed", icon: CheckCircle2 },
};

function jobStatus(tick: number, job: number): keyof typeof statuses {
  if (tick <= job) return "queued";
  if (tick <= job + RUN_TICKS) return "executing";
  return "completed";
}

export function MigrationWorkflow() {
  const board = useRef<HTMLDivElement>(null);
  const [tick, setTick] = useState(RUN_TICKS + 3);
  const [visible, setVisible] = useState(false);
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(media.matches);
    update();
    media.addEventListener("change", update);
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { threshold: .25 });
    if (board.current) observer.observe(board.current);
    return () => {
      media.removeEventListener("change", update);
      observer.disconnect();
    };
  }, []);

  const playing = visible && !reduced;
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => setTick(current => current + 1), TICK_MS);
    return () => window.clearInterval(timer);
  }, [playing]);

  const top = tick - RUN_TICKS - 1;
  const jobs = Array.from({ length: VISIBLE_ROWS + 2 }, (_, index) => top - 1 + index).filter(job => job >= 0);
  const opened = Math.max(0, top + 1);

  return (
    <section id="how" aria-label="How it works" className={styles.section}>
      <h2 className={styles.sectionHeading}>From breaking change to pull request.</h2>
      <div className={styles.workflow} data-workflow-showcase>
        <div className={styles.board} ref={board} data-task-queue data-playing={playing}>
          <Terminal className={styles.terminal}>
            <span className={styles.queueHeader}>
              <span><b>Migration jobs</b><small>Example jobs</small></span>
              <span className={styles.organization}>github.com/acme</span>
            </span>
            <span className={styles.tasks} role="list" aria-label="Migration tasks">
              {jobs.map(job => {
                const task = TASKS[job % TASKS.length];
                const status = jobStatus(tick, job);
                const { label, icon: Icon } = statuses[status];
                const row = job - top;
                return (
                  <span
                    key={job}
                    role="listitem"
                    className={styles.task}
                    data-status={status}
                    aria-hidden={row < 0 || row >= VISIBLE_ROWS}
                    style={{ transform: `translateY(${row * 100}%)` }}
                  >
                    <span className={styles.taskName}><code>{task.name}</code><small>{task.repo}</small></span>
                    <span className={styles.status} key={status}><Icon size={17} aria-hidden="true" />{label}</span>
                    <span className={styles.env} data-trigger={task.trigger}>{task.trigger}</span>
                  </span>
                );
              })}
            </span>
          </Terminal>
          <div className={styles.queueFooter}>
            <span className={styles.result}><span className={styles.indicator} /> Running continuously</span>
            <span className={styles.result}><GitPullRequest size={16} aria-hidden="true" /> {opened} pull {opened === 1 ? "request" : "requests"} opened</span>
          </div>
        </div>
        <div className={styles.workflowCopy}>
          <h3>Code breaks. A fix is already in motion.</h3>
          <p>SyncLab queues the migration, updates affected code, runs your tests, and opens a pull request for review. Keep shipping while the work runs in the background.</p>
        </div>
      </div>
    </section>
  );
}

const filterRows = [
  { label: "Executing", count: 2, status: "executing", icon: LoaderCircle },
  { label: "Completed", count: 8, status: "completed", icon: CheckCircle2 },
  { label: "Queued", count: 3, status: "queued", icon: Clock3 },
  { label: "Failed", count: 1, status: "failed", icon: CircleX },
];

const filterFrames = ["", "C", "Co", "Com", "Comp", "Com", "Co", "C"] as const;

export function DebugFeatures() {
  const filterPreview = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState("");
  const [frame, setFrame] = useState(0);
  const [manual, setManual] = useState(false);
  const [visible, setVisible] = useState(false);
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(media.matches);
    update();
    media.addEventListener("change", update);
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { threshold: .5 });
    if (filterPreview.current) observer.observe(filterPreview.current);
    return () => {
      media.removeEventListener("change", update);
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!visible || reduced || manual) return;
    const delay = frame === 0 ? 1800 : frame === 4 ? 1800 : 180;
    const timer = window.setTimeout(() => setFrame(current => (current + 1) % filterFrames.length), delay);
    return () => window.clearTimeout(timer);
  }, [frame, manual, reduced, visible]);

  const query = manual ? filter : reduced ? "" : filterFrames[frame];
  const matchingRows = filterRows.filter(({ label }) => label.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <section aria-label="Every run, on record" className={styles.section}>
      <h2 className={styles.sectionHeading}>See what broke, and what changed.</h2>
      <div className={styles.features}>
        <article className={styles.feature}>
          <h3>Failure alerts</h3>
          <p>Spot failed migrations and inspect the execution logs to find what went wrong.</p>
          <div className={styles.preview}>
            <div className={styles.alertStack} data-alert-stack>
              <div className={styles.alertBehind} aria-hidden="true">
                <CircleX size={15} /><code>{"express 4 -> 5"}</code><span>acme/api</span>
              </div>
              <div className={styles.alertBehind} aria-hidden="true">
                <CircleX size={15} /><code>{"react 18 -> 19"}</code><span>acme/web</span>
              </div>
              <div className={styles.alert}>
                <div className={styles.alertTitle}><CircleX size={20} aria-hidden="true" /><span><code>{"zod 3 -> 4"}</code> failed</span></div>
                <div className={styles.alertMeta}>Dec 9 · 10:24 AM</div>
                <details className={styles.logs}>
                  <summary>View logs <ArrowUpRight size={13} aria-hidden="true" /></summary>
                  <pre>{'test: 11 / 13 passed after refactor\nNo pull request opened'}</pre>
                </details>
                <span className={styles.repo}>acme/assistant</span>
              </div>
            </div>
          </div>
        </article>
        <article className={styles.feature}>
          <h3>Filter by status</h3>
          <p>Find migration runs by status and focus on the jobs that need your attention.</p>
          <div className={styles.preview}>
            <div className={styles.filter} ref={filterPreview}>
              <div className={styles.filterHeading}>
                <Search size={17} aria-hidden="true" />
                <input type="search" aria-label="Filter example migration runs" placeholder="Filter by status..." value={query} onFocus={() => { setFilter(query); setManual(true); }} onChange={event => { setManual(true); setFilter(event.target.value); }} />
                {!reduced && (
                  <button type="button" className={styles.filterControl} aria-label={manual ? "Play filter demo" : "Pause filter demo"} onClick={() => {
                    if (manual) {
                      setFrame(0);
                      setFilter("");
                      setManual(false);
                    } else {
                      setFilter(query);
                      setManual(true);
                    }
                  }}>{manual ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}</button>
                )}
              </div>
              {matchingRows.length === 0 && <p className={styles.noMatches}>No matching statuses</p>}
              {matchingRows.map(({ label, count, status, icon: Icon }) => (
                <div className={styles.filterRow} data-status={status} key={label}><Icon size={16} aria-hidden="true" /><span>{label}</span><span className={styles.count}>{count}</span></div>
              ))}
            </div>
          </div>
        </article>
        <article className={styles.feature}>
          <h3>Every fix is a pull request</h3>
          <p>Each migration lands on its own branch, as a pull request your team reviews and merges.</p>
          <div className={styles.preview}>
            <div className={styles.versions}>
              <div className={styles.version}>
                <code>synclab/api-openai-7f3a</code><span className={styles.versionTag}>OPEN</span>
                <span className={styles.versionLabel}>PR #42, awaiting review</span><IconBrandOpenai className={styles.provider} role="img" aria-label="OpenAI" />
              </div>
              <div className={styles.versionConnector}><GitPullRequest size={15} aria-hidden="true" /></div>
              <div className={styles.version} data-previous>
                <code>synclab/zod-4.0.0</code><span className={styles.previousTag}>MERGED</span>
                <span className={styles.versionLabel}>PR #41</span><IconBrandNpm className={styles.provider} role="img" aria-label="npm" />
              </div>
            </div>
          </div>
        </article>
      </div>
      <p className={styles.exampleNote}>Illustrative migration activity</p>
    </section>
  );
}

const technologies = [
  { label: "OpenAI", Icon: IconBrandOpenai },
  { label: "Claude", Icon: ClaudeMark },
  { label: "Stripe", Icon: IconBrandStripe },
  { label: "Salesforce", Icon: SalesforceMark },
  { label: "Twilio", Icon: IconBrandTwilio },
  { label: "AWS", Icon: IconBrandAws },
  { label: "React", Icon: IconBrandReact },
  { label: "Next.js", Icon: IconBrandNextjs },
] as const;

export function TechnologyStrip() {
  return (
    <section aria-labelledby="technology-strip-heading" className={styles.technologyStrip}>
      <h2 id="technology-strip-heading">Keeps pace with<br /> your APIs and SDKs.</h2>
      <ul className={styles.technologies}>
        {technologies.map(({ label, Icon }) => (
          <li key={label}>
            <Icon aria-hidden="true" />
            <span>{label}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
