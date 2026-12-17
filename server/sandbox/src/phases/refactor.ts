import { promises as fs } from 'node:fs';
import path from 'node:path';
import { loadConfig, type SandboxConfig } from '../config.js';
import { collectSourceFiles } from '../files.js';
import { analyzeDependencyUsage, type DependencyUsage } from '../analysis/imports.js';
import { readBreakingChanges, readTestOutput, readValidationFailure } from '../state.js';
import { createRefactorChain } from '../llm/refactor-chain.js';
import { isRetryableModelError } from '../llm/errors.js';
import type { PhaseResult, StepLog } from '../result.js';

interface Candidate {
  absolutePath: string;
  relativePath: string;
  contents: string;
  usage: DependencyUsage;
}

interface Selection {
  candidates: Candidate[];
  /** Impacted files that could not be sent. An API change cannot pass validation without them. */
  blocked: string[];
  /** Files a retry may skip, such as a cited test that is too large to send. */
  skipped: string[];
}

const NO_USAGE: DependencyUsage = { importedNames: [], usageLines: [] };

const CITED_FILE =
  /file:\/\/(\/[^\s'")]+?\.(?:tsx?|jsx?|mjs|cjs))(?::\d+(?::\d+)?|\(\d+,\d+\))|[\s'"`(=]((?:\/|[A-Za-z0-9_@./-])+\.(?:tsx?|jsx?|mjs|cjs))(?::\d+(?::\d+)?|\(\d+,\d+\))/g;

/**
 * A retry can correct a test that still expects the removed call. Node reports
 * the compiled file, so `dist/chat.spec.js` is read back as `src/chat.spec.ts`
 * when that source exists. `node_modules`, paths outside the checkout, and
 * generated output with no source file are left alone.
 */
export async function filesCitedByTestFailure(repoDir: string, output: string): Promise<string[]> {
  const seen = new Set<string>();
  const files: string[] = [];

  for (const match of output.matchAll(CITED_FILE)) {
    const raw = decodeURIComponent(match[1] ?? match[2]);
    const absolute = path.isAbsolute(raw) ? raw : path.resolve(repoDir, raw);
    const relative = path.relative(repoDir, absolute);
    if (relative.startsWith('..') || path.isAbsolute(relative) || relative.split(path.sep).includes('node_modules')) {
      continue;
    }

    const source = await sourceForCitedFile(repoDir, relative);
    if (!source || seen.has(source)) continue;
    seen.add(source);
    files.push(source);
  }

  return files;
}

async function sourceForCitedFile(repoDir: string, relative: string): Promise<string | undefined> {
  const parts = relative.split(path.sep);
  const dist = parts.lastIndexOf('dist');
  const file = parts[parts.length - 1] ?? '';
  if (dist >= 0 && /\.jsx?$/.test(file)) {
    const mapped = parts.slice();
    mapped[dist] = 'src';
    mapped[mapped.length - 1] = file.replace(/\.jsx?$/, file.endsWith('.jsx') ? '.tsx' : '.ts');
    const mappedRelative = mapped.join(path.sep);
    if (await resolveImpactedFile(repoDir, mappedRelative)) return mappedRelative;
    if (file.endsWith('.js')) {
      mapped[mapped.length - 1] = file.replace(/\.js$/, '.tsx');
      const tsx = mapped.join(path.sep);
      if (await resolveImpactedFile(repoDir, tsx)) return tsx;
    }
    return undefined;
  }

  return (await resolveImpactedFile(repoDir, relative)) ? relative : undefined;
}

/**
 * Only a regular file reached without leaving the checkout: repository code
 * has had the tree since install and could have planted a link to anywhere.
 */
async function resolveImpactedFile(repoDir: string, relativePath: string): Promise<string | undefined> {
  const absolutePath = path.join(repoDir, relativePath);
  const stat = await fs.lstat(absolutePath).catch(() => undefined);
  if (!stat?.isFile()) {
    return undefined;
  }

  const real = await fs.realpath(absolutePath);
  return real === path.join(await fs.realpath(repoDir), relativePath) ? absolutePath : undefined;
}

/**
 * Keeps whole repositories out of the prompt. A dependency migration sends
 * only files the AST scan finds importing it, each with its call sites
 * already identified. An API change sends the files its impact recorded,
 * and a later attempt also sends source files the failing test named.
 */
async function selectCandidates(config: SandboxConfig): Promise<Selection> {
  const candidates: Candidate[] = [];
  const blocked: string[] = [];
  const skipped: string[] = [];

  function consider(absolutePath: string, contents: string, usage: DependencyUsage, impact: boolean): void {
    const relativePath = path.relative(config.repoDir, absolutePath);
    const notes = impact ? blocked : skipped;

    if (Buffer.byteLength(contents, 'utf8') > config.llm.maxFileBytes) {
      notes.push(`${relativePath} (over the ${config.llm.maxFileBytes} byte limit)`);
      return;
    }

    if (candidates.length >= config.llm.maxFiles) {
      notes.push(`${relativePath} (over the ${config.llm.maxFiles} file limit)`);
      return;
    }

    candidates.push({ absolutePath, relativePath, contents, usage });
  }

  const { migration } = config;
  if (migration.kind === 'dependency') {
    for (const absolutePath of await collectSourceFiles(config.repoDir)) {
      const contents = await fs.readFile(absolutePath, 'utf8');
      const usage = analyzeDependencyUsage(contents, migration.dependency.name);
      if (usage) {
        consider(absolutePath, contents, usage, false);
      }
    }
    return { candidates, blocked, skipped };
  }

  for (const file of migration.files) {
    const absolutePath = await resolveImpactedFile(config.repoDir, file);
    if (!absolutePath) {
      blocked.push(`${file} (not a regular file inside the repository)`);
      continue;
    }
    consider(absolutePath, await fs.readFile(absolutePath, 'utf8'), NO_USAGE, true);
  }

  // The first attempt migrates the impact. A later attempt also rewrites a
  // test the failure named, which is the only way a suite that pins the old
  // call can pass.
  if (config.llm.attempt > 1) {
    const output = await readTestOutput(config.stateDir);
    const cited = output ? await filesCitedByTestFailure(config.repoDir, output) : [];
    const sent = new Set(candidates.map((candidate) => candidate.relativePath));
    for (const file of cited) {
      if (sent.has(file)) continue;
      const absolutePath = await resolveImpactedFile(config.repoDir, file);
      if (!absolutePath) continue;
      consider(absolutePath, await fs.readFile(absolutePath, 'utf8'), NO_USAGE, false);
      sent.add(file);
    }
  }

  return { candidates, blocked, skipped };
}

export async function refactor(): Promise<PhaseResult> {
  const config = loadConfig();
  const steps: StepLog[] = [];

  const breakingChanges = await readBreakingChanges(config.stateDir);
  // Only a retry has something to learn from.
  const previousTestOutput =
    config.llm.attempt > 1 ? await readTestOutput(config.stateDir) : undefined;
  const previousValidation =
    config.llm.attempt > 1 ? await readValidationFailure(config.stateDir) : undefined;

  const { candidates, blocked, skipped } = await selectCandidates(config);

  // Validation rejects any literal use left in an impacted file, so a file the
  // model never sees would fail every attempt: stop before spending them.
  if (config.migration.kind === 'api_change' && blocked.length > 0) {
    const error = [
      `${blocked.length} impacted file(s) cannot be sent to the model, so the migration could never pass validation:`,
      ...blocked.map((entry) => `Skipped ${entry}`),
    ].join('\n');
    steps.push({ step: 'REFACTOR', output: error });
    return { phase: 'refactor', ok: false, error, steps };
  }

  if (candidates.length === 0) {
    const reason =
      config.migration.kind === 'dependency'
        ? `No source file imports "${config.migration.dependency.name}"`
        : 'None of the impacted files could be sent';
    steps.push({
      step: 'REFACTOR',
      output: [
        `${reason}, so nothing was sent to the model.`,
        ...skipped.map((entry) => `Skipped ${entry}`),
      ].join('\n'),
    });
    return { phase: 'refactor', ok: true, steps, data: { changedFiles: [] } };
  }

  const refactorFile = createRefactorChain(config);
  const changedFiles: string[] = [];
  const notes: string[] = [];

  for (const candidate of candidates) {
    let result;

    try {
      result = await refactorFile({
        relativePath: candidate.relativePath,
        contents: candidate.contents,
        usage: candidate.usage,
        breakingChanges,
        previousTestOutput,
        previousValidation,
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      steps.push({ step: 'REFACTOR', output: [...notes, message].join('\n') });

      return {
        phase: 'refactor',
        ok: false,
        error: `model call failed on ${candidate.relativePath}: ${message}`,
        steps,
        // The worker turns this into a delayed BullMQ retry rather than a
        // permanent failure.
        data: { retryable: isRetryableModelError(error) },
      };
    }

    if (!result.changed || result.contents === candidate.contents) {
      notes.push(`${candidate.relativePath}: left alone - ${result.reason}`);
      continue;
    }

    await fs.writeFile(candidate.absolutePath, result.contents, 'utf8');
    changedFiles.push(candidate.relativePath);
    notes.push(`${candidate.relativePath}: ${result.reason}`);
  }

  steps.push({
    step: 'REFACTOR',
    output: [
      `Attempt ${config.llm.attempt}/${config.llm.maxAttempts} using ${config.llm.model}`,
      `Rewrote ${changedFiles.length} of ${candidates.length} candidate file(s).`,
      ...notes,
      ...skipped.map((entry) => `Skipped ${entry}`),
    ].join('\n'),
  });

  return { phase: 'refactor', ok: true, steps, data: { changedFiles } };
}
