export interface FailedTests {
  /** Titles the report named, in the order it printed them. */
  names: string[];
}

/**
 * Names every failure in a Node, Jest, or Vitest report.
 * Returns undefined when the output is not one of those reports, or when the
 * named failures do not account for the whole failure count, so a caller can
 * refuse to treat an unread failure as known.
 */
export function readFailedTests(output: string): FailedTests | undefined {
  const spec = output.includes('✖ failing tests:');
  const tap = /^not ok \d+ - /m.test(output) && /^# fail \d+\s*$/m.test(output);
  const jest = /^Tests:\s+\d+ failed\b/m.test(output);
  const vitest = /^\s*Tests\s+\d+ failed\b/m.test(output);
  const kinds = [spec, tap, jest, vitest].filter(Boolean);
  if (kinds.length !== 1) return undefined;
  if (spec) return specFailures(output);
  if (tap) return tapFailures(output);
  if (jest) return titledFailures(output, /^ {2}● (?!Console\b)(.+)$/gm, jestCount(output));
  return titledFailures(output, /^ FAIL\s+\S+\s+>\s+(.+)$/gm, vitestCount(output));
}

function jestCount(output: string): number | undefined {
  const match = /^Tests:\s+(\d+) failed\b/m.exec(output);
  return match ? Number(match[1]) : undefined;
}

function vitestCount(output: string): number | undefined {
  const match = /^\s*Tests\s+(\d+) failed\b/m.exec(output);
  return match ? Number(match[1]) : undefined;
}

function titledFailures(
  output: string,
  pattern: RegExp,
  expected: number | undefined,
): FailedTests | undefined {
  if (expected === undefined) return undefined;
  const names = [...output.matchAll(pattern)].map((match) => match[1].trim());
  if (names.length !== expected || names.length === 0) return undefined;
  return { names };
}

/** Node's default reporter. Every non-subtestsFailed failure is an ✖ line under "failing tests", with no duration when duration_ms is 0. The summary fail count also includes parents that section omits, so it is not the length of this list. */
function specFailures(output: string): FailedTests | undefined {
  const section = output.split('✖ failing tests:').slice(1).join('✖ failing tests:');
  const lines = section.split('\n');
  const names: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith('✖')) continue;
    const match = /^✖ (.+)$/.exec(lines[i]);
    if (!match) return undefined;
    const cancelled =
      (lines[i + 1] ?? '').trim() === "'test did not finish before its parent and was cancelled'";
    const name = cancelled ? match[1] : match[1].replace(/ \([\d.]+ms\)$/, '');
    if (name.length === 0) return undefined;
    names.push(name);
  }
  if (names.length === 0) return undefined;
  return { names };
}

/** Node's TAP reporter. A parent whose failureType is 'subtestsFailed' repeats a child failure. Only a type 'test' parent counts toward # fail; cancelledByParent counts toward # cancelled. */
function tapFailures(output: string): FailedTests | undefined {
  const lines = output.split('\n');
  const names: string[] = [];
  let failed = 0;
  let cancelled = 0;
  for (let i = 0; i < lines.length; i++) {
    const header = /^\s*not ok \d+ - (.+)$/.exec(lines[i]);
    if (!header) continue;
    if (lines[i + 1]?.trim() !== '---') return undefined;
    const yaml: string[] = [];
    for (i += 2; i < lines.length && lines[i].trim() !== '...'; i++) yaml.push(lines[i]);
    const failureType = yamlField(yaml, 'failureType');
    const type = yamlField(yaml, 'type');
    if (failureType === undefined || (type !== "'test'" && type !== "'suite'")) return undefined;
    if (failureType === "'cancelledByParent'") {
      cancelled += 1;
      names.push(header[1]);
      continue;
    }
    if (failureType === "'subtestsFailed'") {
      if (type === "'test'") failed += 1;
      continue;
    }
    names.push(header[1]);
    if (type === "'test'") failed += 1;
  }
  const declaredFail = /^# fail (\d+)\s*$/m.exec(output);
  const declaredCancelled = /^# cancelled (\d+)\s*$/m.exec(output);
  if (!declaredFail || !declaredCancelled || names.length === 0) return undefined;
  if (failed !== Number(declaredFail[1]) || cancelled !== Number(declaredCancelled[1])) return undefined;
  return { names };
}

function yamlField(yaml: string[], key: string): string | undefined {
  const prefix = `${key}:`;
  const line = yaml.map((entry) => entry.trim()).find((entry) => entry.startsWith(prefix));
  if (line === undefined) return undefined;
  return line.slice(prefix.length).trim();
}
