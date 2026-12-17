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
      type: 'test'
      failureType: 'testCodeFailure'
      error: '1 !== 2'
      ...
    ok 2 - subtracts numbers
      ---
      duration_ms: 0.05
      ...
not ok 1 - math
  ---
  type: 'suite'
  failureType: 'subtestsFailed'
  error: '1 subtest failed'
  ...
# tests 2
# suites 1
# fail 1
# cancelled 0
`;

const SPEC_HOOK = `
✖ suite (0.28ms)
ℹ tests 2
ℹ fail 0
ℹ cancelled 2

✖ failing tests:

test at suite.test.js:8:3
✖ adds numbers
  'test did not finish before its parent and was cancelled'

test at suite.test.js:11:3
✖ second
  'test did not finish before its parent and was cancelled'

test at suite.test.js:4:1
✖ suite (0.28ms)
  Error: hook blew up
`;

const SPEC_UNREAD = `
✖ failing tests:

✖ adds numbers (1ms)
✖\tsecond
`;

const SPEC_TITLE_DURATION = `
✖ failing tests:

test at suite.test.js:8:3
✖ waits (500ms)
  'test did not finish before its parent and was cancelled'

test at suite.test.js:4:1
✖ suite (0.28ms)
  Error: hook blew up

test at math.test.js:17:3
✖ instant (500ms) (0.10025ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
  1 !== 2
`;

const TAP_NESTED = `
not ok 1 - adds numbers
  ---
  type: 'test'
  failureType: 'testCodeFailure'
  error: '1 !== 2'
  ...
not ok 2 - parent
  ---
  type: 'test'
  failureType: 'subtestsFailed'
  error: '1 subtest failed'
  ...
# tests 2
# fail 2
# cancelled 0
`;

const TAP_HOOK = `
not ok 1 - adds numbers
  ---
  type: 'test'
  failureType: 'cancelledByParent'
  error: 'test did not finish before its parent and was cancelled'
  ...
not ok 2 - second
  ---
  type: 'test'
  failureType: 'cancelledByParent'
  error: 'test did not finish before its parent and was cancelled'
  ...
not ok 3 - suite
  ---
  type: 'suite'
  failureType: 'hookFailed'
  error: 'hook blew up'
  ...
# tests 2
# suites 1
# fail 0
# cancelled 2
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

  it('names a TAP failure and skips a suite parent whose subtest failed', () => {
    assert.deepEqual(readFailedTests(TAP), { names: ['adds numbers'] });
  });

  it('names every spec failure, including a cancelled test with no duration', () => {
    assert.deepEqual(readFailedTests(SPEC_HOOK), { names: ['adds numbers', 'second', 'suite'] });
  });

  it('keeps a cancelled spec title that ends in a duration and strips only an appended duration', () => {
    assert.deepEqual(readFailedTests(SPEC_TITLE_DURATION), {
      names: ['waits (500ms)', 'suite', 'instant (500ms)'],
    });
  });

  it('refuses a spec section that still has an unread failure line', () => {
    assert.equal(readFailedTests(SPEC_UNREAD), undefined);
  });

  it('counts a TAP test parent toward the fail summary without naming it', () => {
    assert.deepEqual(readFailedTests(TAP_NESTED), { names: ['adds numbers'] });
  });

  it('names a TAP hook failure and checks cancelled tests against the cancelled summary', () => {
    assert.deepEqual(readFailedTests(TAP_HOOK), { names: ['adds numbers', 'second', 'suite'] });
  });

  it('refuses a TAP summary that counts a suite parent or miscounts cancellations', () => {
    assert.equal(readFailedTests(TAP.replace('# fail 1', '# fail 2')), undefined);
    assert.equal(readFailedTests(TAP_HOOK.replace('# cancelled 2', '# cancelled 1')), undefined);
  });

  it('does not treat an unquoted subtestsFailed diagnostic as a skipped parent', () => {
    const unquoted = TAP
      .replace("failureType: 'subtestsFailed'", 'failureType: subtestsFailed')
      .replace('# fail 1', '# fail 2');
    assert.equal(readFailedTests(unquoted), undefined);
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
