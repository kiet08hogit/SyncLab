import { run } from '../exec.js';
import path from 'node:path';
import { loadConfig } from '../config.js';
import { detectPackageManager, packageManagerEnv, testCommand } from '../package-manager.js';
import { clearTestOutput, clearValidationFailure, writeTestOutput } from '../state.js';
import { readFailedTests } from '../test-report.js';
import type { PhaseResult, StepLog } from '../result.js';
import { projectDirectories } from '../project-directories.js';

type AcceptedFailures = { ok: true; names?: Set<string> } | { ok: false };

function readAcceptedFailures(): AcceptedFailures {
  const raw = process.env.ACCEPTED_TEST_FAILURES;
  if (raw === undefined || raw === '') return { ok: true };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false };
  }
  if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== 'string' || item.length === 0)) {
    return { ok: false };
  }
  if (parsed.length === 0) return { ok: true };
  return { ok: true, names: new Set(parsed) };
}

/**
 * Executes repository code, which is why its container is started with no
 * network and no credentials of any kind.
 *
 * With TEST_BASELINE=true it runs once before the upgrade, on the version the
 * repository already had, so a suite that was failing all along is not
 * mistaken for a migration the model got wrong.
 * ACCEPTED_TEST_FAILURES names titles that may fail. Any other reported
 * failure, or a report that does not name each failure, still fails the phase.
 */
export async function test(): Promise<PhaseResult> {
  const config = loadConfig();
  const baseline = process.env.TEST_BASELINE === 'true';
  const accepted = readAcceptedFailures();
  const steps: StepLog[] = [];
  if (!accepted.ok) {
    return {
      phase: 'test',
      ok: false,
      error: 'ACCEPTED_TEST_FAILURES must be a JSON list of test titles',
      steps,
    };
  }

  const label = baseline
    ? 'Baseline run before the upgrade'
    : `Attempt ${config.llm.attempt}/${config.llm.maxAttempts}`;
  for (const directory of await projectDirectories(config)) {
    const pm = await detectPackageManager(directory);
    const { command, args } = testCommand(pm);
    const result = await run(command, args, {
      cwd: directory,
      env: packageManagerEnv(config.workspace),
    });
    // The next refactor attempt reads this back to correct itself.
    await writeTestOutput(config.stateDir, result.output);
    steps.push({
      step: baseline ? 'BASELINE' : 'TEST',
      output: `${label}\n$ ${command} ${args.join(' ')}${directory === config.repoDir ? '' : ` (${path.relative(config.repoDir, directory)})`}\n${result.output}`,
      exitCode: result.code,
    });

    if (result.code !== 0) {
      // This attempt never reached validation, so a reason from the previous
      // attempt must not ride along beside the new test failure.
      await clearValidationFailure(config.stateDir);
      const known = accepted.names;
      const report = known ? readFailedTests(result.output) : undefined;
      const unexpected = report?.names.filter((name) => !known?.has(name));
      if (known && report && unexpected && unexpected.length === 0) {
        // A later refactor attempt reads this file. Known failures are not a
        // correction for it to chase.
        await clearTestOutput(config.stateDir);
        const step = steps[steps.length - 1];
        step.exitCode = 0;
        step.output += `\nAccepted known failures: ${report.names.join(', ')}`;
        continue;
      }
      const detail =
        known && unexpected && unexpected.length > 0
          ? `: ${unexpected.join(', ')}`
          : known
            ? ', and the report did not name each failure'
            : '';
      return {
        phase: 'test',
        ok: false,
        error: `test suite failed with exit code ${result.code}${detail}`,
        steps,
      };
    }
  }

  return { phase: 'test', ok: true, steps };
}
