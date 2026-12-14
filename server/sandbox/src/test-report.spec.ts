import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFailedTests } from './test-report.js';

const SPEC = `
▶ math
  ✖ adds numbers (0.719291ms)
  ✔ subtracts numbers (0.059791ms)
✖ math (1.074875ms)
ℹ tests 3
ℹ fail 2

✖ failing tests:

test at math.test.js:4:11
✖ adds numbers (0.719291ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
  1 !== 2
`;

const TAP = `
# Subtest: math
    # Subtest: adds numbers
    not ok 1 - adds numbers
      ---
      failureType: 'testCodeFailure'
      error: '1 !== 2'
      ...
    ok 2 - subtracts numbers
      ---
      duration_ms: 0.05
      ...
not ok 1 - math
  ---
  failureType: 'subtestsFailed'
  error: '1 subtest failed'
  ...
# fail 2
`;

const JEST = `
FAIL src/add.test.js
  ● math › adds numbers

    expect(received).toBe(expected)

Tests:       1 failed, 1 passed, 2 total
`;

const VITEST = `
 FAIL  src/add.test.ts > math > adds numbers
AssertionError: expected 1 to be 2

      Tests  1 failed | 1 passed (2)
`;

describe('readFailedTests', () => {
  it('names the leaf failure in the default Node report, not the parent', () => {
    assert.deepEqual(readFailedTests(SPEC), { names: ['adds numbers'] });
  });

  it('names a TAP failure and skips a parent whose subtest failed', () => {
    assert.deepEqual(readFailedTests(TAP), { names: ['adds numbers'] });
  });

  it('names a Jest failure from the ● title', () => {
    assert.deepEqual(readFailedTests(JEST), { names: ['math › adds numbers'] });
  });

  it('names a Vitest failure from the text after FAIL', () => {
    assert.deepEqual(readFailedTests(VITEST), { names: ['math > adds numbers'] });
  });

  it('refuses a report whose summary and titles disagree', () => {
    assert.equal(readFailedTests(JEST.replace('1 failed', '2 failed')), undefined);
    assert.equal(readFailedTests('Tests:       1 failed, 1 total\n'), undefined);
  });

  it('refuses output that is not a recognized report', () => {
    assert.equal(readFailedTests('npm ERR! Test failed. See above for more details.'), undefined);
  });
});
