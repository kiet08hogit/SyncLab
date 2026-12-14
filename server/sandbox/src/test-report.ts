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

/** Node's default reporter. The summary counts a parent whose child failed, so the leaf list under "failing tests" is the set a caller can name. */
function specFailures(output: string): FailedTests | undefined {
  const section = output.split('✖ failing tests:').slice(1).join('✖ failing tests:');
  const names = [...section.matchAll(/^✖ (.+) \([\d.]+ms\)$/gm)].map((match) => match[1]);
  if (names.length === 0) return undefined;
  return { names };
}

/** Node's TAP reporter. A parent `not ok` with failureType subtestsFailed is the child failure again, not a second test. */
function tapFailures(output: string): FailedTests | undefined {
  const lines = output.split('\n');
  const names: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const header = /^\s*not ok \d+ - (.+)$/.exec(lines[i]);
    if (!header) continue;
    const yaml: string[] = [];
    if (lines[i + 1]?.trim() === '---') {
      for (i += 2; i < lines.length && lines[i].trim() !== '...'; i++) yaml.push(lines[i]);
    } else {
      return undefined;
    }
    const failureType = yaml.map((line) => line.trim()).find((line) => line.startsWith('failureType:'));
    if (failureType === "failureType: 'subtestsFailed'" || failureType === 'failureType: subtestsFailed') {
      continue;
    }
    if (!failureType) return undefined;
    names.push(header[1]);
  }
  const declared = /^# fail (\d+)\s*$/m.exec(output);
  if (!declared || names.length === 0) return undefined;
  const parents = [...output.matchAll(/failureType: 'subtestsFailed'|failureType: subtestsFailed/g)].length;
  if (names.length + parents !== Number(declared[1])) return undefined;
  return { names };
}
