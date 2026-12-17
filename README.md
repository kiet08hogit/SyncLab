# SyncLab

SyncLab is an autonomous dependency and external API migration agent.
When a dependency ships a breaking release, SyncLab clones the affected repository, upgrades the dependency, rewrites the code that uses it with an LLM, proves the change with the repository's own test suite and a validation pass, and opens a pull request.
It also scans connected repositories for Anthropic and OpenAI API usage, watches those providers for breaking changes, and queues a migration for each repository a confirmed change affects.
SyncLab's own repository can be connected to this loop, but automatic self-maintenance is still a Phase 10 goal.

The untrusted repository code never runs on the orchestrating server.
Every step that touches it runs in a short-lived, locked-down Docker container.
Install and upgrade may execute package scripts with registry network access but no credentials; the test suite runs with neither network nor credentials.

A web dashboard in `web/` shows every migration job, its progress through the pipeline, and its execution log.

- [How it works in one minute](#how-it-works-in-one-minute)
- [High-level workflow](#high-level-workflow)
- [Low-level workflow](#low-level-workflow)
- [Dashboard](#dashboard)
- [Data model](#data-model)
- [Job operations](#job-operations)
- [Failure handling and retries](#failure-handling-and-retries)
- [Repository layout](#repository-layout)
- [Getting started](#getting-started)
- [Testing and benchmarks](#testing-and-benchmarks)
- [Current limitations and roadmap](#current-limitations-and-roadmap)

## How it works in one minute

1. A dependency job starts from a signed Dependabot or Renovate `pull_request` webhook or an authenticated `POST /migrations` request.
   An API-change job starts after a repository scan and a provider-source poll show that a confirmed breaking change affects that repository.
2. The **gateway** records dependency jobs and queues repository scans after installation, default-branch pushes, or a manual scan request.
   The **API monitor** polls Anthropic and OpenAI sources on a schedule or by request, records changed snapshots, and identifies breaking changes.
3. **Impact analysis** matches confirmed changes against each repository's latest completed scan.
   Only confirmed, migratable impacts create `api_change` jobs; possible impacts and `behavior_changed` findings remain visible without starting a migration.
4. A **worker** claims a migration job and runs short-lived sandbox containers over one shared Docker volume:
   `prepare`, a validation baseline, `install`, a baseline `test`, then `refactor`, `test`, and `validate` in a loop, followed by `publish`.
   Dependency jobs run `upgrade` before the loop; API-change jobs run it when a required SDK release is recorded.
5. If tests and validation pass, `publish` pushes a branch and opens a pull request, and the job is marked `COMPLETED` with the PR URL.

A confirmed breaking change queues a job on its own, whenever impacts are recomputed.
Each affected repository gets one `api_change` job, and only when the impact's confidence is `confirmed` and the change itself is `confirmed`.
`behavior_changed` is recorded and never queued.
The job points at the breaking change and stores an SDK package and minimum version only when the change requires one.
A job that already exists for that repository and change is left untouched, including a job that `FAILED`.
Sooner effective dates run first.
A change with no effective date runs last among API-change jobs, and dependency jobs have no queue priority, so they run before any of them.
The worker skips `upgrade` for an API-change job unless it names the SDK package and minimum version the change requires.
A repository already on that release or a newer one is not downgraded.
If the queue rejects the job, that job is marked `FAILED` with the queue error.

## High-level workflow

### System architecture

```mermaid
flowchart LR
    subgraph Triggers
        GH["Dependabot / Renovate<br/>pull_request webhook"]
        API["POST /migrations"]
        PUSH["Installation or<br/>default-branch push"]
        POLL["Scheduled or<br/>manual provider poll"]
    end

    subgraph Server["server/api (NestJS)"]
        GW["Gateway<br/>APP_ROLE=gateway"]
        SC["Scan worker"]
        MON["API monitor"]
        IMP["Impact analysis"]
        WK["Migration worker"]
    end

    PG[("PostgreSQL<br/>jobs, scans, usages,<br/>sources, changes, impacts")]
    RD[("Redis<br/>BullMQ scan, monitor,<br/>migration queues")]

    subgraph Docker["Docker host"]
        VOL[("Named volume<br/>/workspace")]
        S["clone, scan<br/>API usage"]
        C["classify<br/>release notes"]
        M["prepare, install, upgrade when required,<br/>refactor, test, validate, publish"]
    end

    LLM["Gemini or Claude<br/>via LangChain.js and the Anthropic SDK"]
    SOURCES["Anthropic and OpenAI<br/>change sources"]
    REPO["Connected GitHub repositories"]

    GH --> GW
    API --> GW
    PUSH --> GW
    POLL --> RD
    GW -->|"queue dependency job or scan"| RD
    RD --> SC
    RD --> WK
    RD --> MON
    SC --> S
    S --> REPO
    SC -->|"store usages"| PG
    MON --> SOURCES
    MON --> C
    C --> LLM
    MON -->|"store changes"| PG
    PG --> IMP
    IMP -->|"queue confirmed impacts"| RD
    IMP --> PG
    WK --> M
    M --> REPO
    M --> LLM
    S --- VOL
    M --- VOL
    GW --> PG
    WK --> PG
```

The gateway and workers are the same NestJS application started in different roles.
`APP_ROLE=all` (the default) runs both in one process.
Running one gateway and several `APP_ROLE=worker` processes lets jobs run in parallel across the scan, monitor, and migration queues.

### Dependency migration sequence

```mermaid
sequenceDiagram
    autonumber
    participant Src as GitHub or API client
    participant GW as Gateway
    participant DB as PostgreSQL
    participant Q as Redis (BullMQ)
    participant WK as Worker
    participant SB as Sandbox containers
    participant LLM as Model (Gemini or Claude)
    participant GH as GitHub

    Src->>GW: bot pull_request webhook or POST /migrations
    GW->>GW: verify HMAC signature, or resolve the bearer token to a user or the service
    GW->>DB: upsert Repository, create MigrationJob (unique per repo, dependency, version)
    GW->>Q: add process-migration job (3 attempts, exponential backoff)
    GW-->>Src: 202 Accepted {id, status, queued}

    Q->>WK: deliver job
    WK->>DB: advisory lock, then claim IN_PROGRESS or PUBLISHING
    WK->>WK: mint short-lived GitHub installation token

    WK->>SB: prepare
    SB->>GH: clone repository
    SB->>GH: fetch release notes for the target version
    WK->>SB: validate baseline (no network, no secrets)
    WK->>SB: install (no token)
    SB->>SB: npm, pnpm or yarn install, with install scripts
    WK->>SB: test, baseline (no network, no secrets)
    SB->>SB: suite must pass on the current version
    WK->>SB: upgrade (no token)
    SB->>SB: install dep@version

    loop up to LLM_MAX_ATTEMPTS
        WK->>SB: refactor
        SB->>LLM: rewrite each file that imports the dependency
        WK->>SB: test (no network, no secrets)
        SB->>SB: run the test script, save output for the next attempt
        opt suite passed
            WK->>SB: validate (no network, no secrets)
        end
    end

    alt tests and validation passed
        WK->>DB: set PUBLISHING and publication pending; cancellation closes
        WK->>SB: publish
        SB->>GH: fresh clone at the prepared commit, push branch, open pull request
        WK->>DB: COMPLETED + pull_request_url
    else tests failed, validation failed, refactor failed, or nothing changed
        WK->>DB: error_message; QUEUED while attempts remain, else FAILED once this attempt holds the lock
        WK->>Q: retry only when the failure is transient
    end
```

### API-change migration sequence

```mermaid
sequenceDiagram
    autonumber
    participant GH as GitHub
    participant GW as Gateway
    participant SC as Scan worker
    participant MON as API monitor
    participant DB as PostgreSQL
    participant IMP as Impact analysis
    participant Q as Redis (BullMQ)
    participant WK as Migration worker
    participant SB as Sandbox containers

    GH->>GW: installation or default-branch push webhook
    GW->>Q: enqueue repository scan
    Q->>SC: deliver scan
    SC->>SB: clone with token, then scan without network or credentials
    SC->>DB: store API usages from latest completed scan

    MON->>MON: scheduled or manual provider-source poll
    MON->>DB: store changed snapshot and breaking-change records
    Note over MON,DB: Spec and deprecation changes are confirmed automatically; classified prose needs confirmation.
    SC->>IMP: recompute impacts after scan
    MON->>IMP: recompute auto-confirmed changes
    opt classified prose is confirmed by an admin
        GW->>IMP: recompute confirmed change
    end
    IMP->>DB: recompute impacted repositories and files
    IMP->>Q: enqueue new confirmed, migratable impacts

    Q->>WK: deliver api_change job
    WK->>DB: recheck change and latest confirmed impact
    WK->>SB: prepare, baseline, install, upgrade if required, refactor, test, validate
    alt tests and validation pass
        WK->>SB: publish branch and pull request
        WK->>DB: mark COMPLETED with pull request URL
    else migration cannot be verified
        WK->>DB: record failure and logs
    end
```

## Low-level workflow

### 1. Gateway intake

Code: `server/api/src/gateway/`.
This diagram covers dependency-job intake; installation and push scans and provider monitoring are described in the API-change sequence above.

```mermaid
flowchart TD
    A["POST /webhook"] --> B{"x-hub-signature-256<br/>matches GITHUB_WEBHOOK_SECRET?"}
    B -- no --> X1["401 Unauthorized"]
    B -- yes --> C{"x-github-event"}
    C -- ping --> OK1["202 {ok: true}"]
    C -- "pull_request" --> P{"opened by Dependabot or Renovate,<br/>one npm dependency at the root,<br/>exact version readable?"}
    C -- other --> IGN["202 {ignored: true, reason}"]
    P -- no --> IGN
    P -- yes --> D{"repository.id, full_name,<br/>installation.id present?"}
    D -- no --> X2["400 Bad Request"]
    D -- yes --> E["MigrationJobsService.enqueue"]

    M["POST /migrations"] --> MB{"Bearer token is MIGRATIONS_API_TOKEN,<br/>or a GitHub user token GitHub accepts?"}
    MB -- no --> X3["401 Unauthorized"]
    MB -- yes --> MV{"repoFullName is owner/repo,<br/>dependencyName and targetVersion valid?"}
    MV -- no --> X4["400 Bad Request"]
    MV -- yes --> ML["Look up repo id, installation id<br/>and clone URL on GitHub"]
    ML --> MA{"service token, or the user's<br/>installations reach the repo?"}
    MA -- no --> X5["404 Not Found"]
    MA -- yes --> E

    E --> U["Upsert Repository by github_repo_id"]
    U --> J{"INSERT MigrationJob<br/>unique (repo, dependency, version)"}
    J -- created --> ENQ["queue.add(process-migration)"]
    J -- "duplicate (P2002)" --> S{"existing status"}
    S -- FAILED --> R{"UPDATE status FAILED to QUEUED<br/>where still FAILED"}
    R -- "row updated" --> ENQ
    R -- "another trigger won" --> NQ
    S -- "anything but FAILED" --> NQ["202 {queued: false}"]
    ENQ --> Q1["202 {queued: true}"]
```

Key details:

- Signatures are checked over the raw request body with a constant-time comparison, so a forged or re-serialized payload is rejected.
- Deduplication relies on the database unique constraint rather than read-then-write, so two concurrent deliveries of the same update cannot both create a job.
- The webhook reads the dependency and exact version from the bot's pull request title (Renovate's shortened `to v5` from the change table in its body), and ignores grouped updates, other ecosystems, subdirectories, forks and anything not authored by the bot account.
  See [`server/api/README.md`](server/api/README.md#automatic-trigger-dependabot-and-renovate-pull-requests).
- A user's bearer token is resolved through GitHub to the repositories their installations reach, and every read and write is limited to those repositories by GitHub repository id.
- A redelivered webhook never opens a second pull request, but a job that previously `FAILED` is queued again.
  The conditional `FAILED` to `QUEUED` update is the claim on that retry, so concurrent triggers queue it only once.
- Both triggers share `MigrationJobsService`, so they deduplicate and retry identically.

### 2. Worker job lifecycle

Code: `server/api/src/worker/migration.processor.ts` and `claim-job.ts`.

```mermaid
stateDiagram-v2
    [*] --> QUEUED: gateway creates job
    QUEUED --> IN_PROGRESS: claim on the advisory lock
    QUEUED --> PUBLISHING: claim while publication is still pending
    QUEUED --> CANCELLED: writer cancels
    IN_PROGRESS --> CANCELLED: writer cancels before publication
    IN_PROGRESS --> PUBLISHING: checks passed and cancellation closes
    PUBLISHING --> COMPLETED: pull request opened or found
    IN_PROGRESS --> QUEUED: transient failure, attempts left
    PUBLISHING --> QUEUED: transient failure after recovery, publication pending stays set
    IN_PROGRESS --> FAILED: final or unrecoverable failure while this attempt holds the lock
    PUBLISHING --> FAILED: same failure, publication pending stays set
    FAILED --> QUEUED: same dependency trigger again
    CANCELLED --> QUEUED: explicit restart
    COMPLETED --> COMPLETED: redelivery writes SKIPPED
    CANCELLED --> CANCELLED: redelivery writes SKIPPED
    COMPLETED --> [*]
```

For each job the worker:

1. Takes a PostgreSQL advisory session lock for the job, then claims the row on that connection.
   `COMPLETED` and `CANCELLED` rows are left unchanged and get a `SKIPPED` log.
   A row with publication still pending is claimed as `PUBLISHING`; otherwise the claim sets `IN_PROGRESS`.
   The delivery's restart token has to match the row.
2. Mints a GitHub App installation token (or falls back to `GITHUB_TOKEN` for local development).
   The App private key never leaves the worker.
3. With a hosted `LLM_PROVIDER`, refuses to start without its key (`GEMINI_API_KEY` or `ANTHROPIC_API_KEY`, unrecoverable).
4. Checks the sandbox image exists locally, creates a named volume `synclab-job-<jobId>-<runToken>`, and runs the phases below.
5. Appends every phase's step logs to `execution_logs` only while this attempt still owns the row, then removes every container and the volume, whatever the outcome.

### 3. Sandbox phase loop

Code: `server/api/src/worker/sandbox/docker-sandbox.service.ts` (orchestration) and `server/sandbox/src/phases/` (what runs inside each container).

```mermaid
flowchart TD
    START(["Create volume synclab-job-id-runToken"]) --> PREP["prepare"]
    PREP -- failed --> F1["FAILED, not retried"]
    PREP -- ok --> VBASE["validate (baseline)"]
    VBASE -- failed --> F1
    VBASE -- ok --> INST["install"]
    INST -- failed --> F1
    INST -- ok --> BASE["test (baseline)"]
    BASE -- fail --> F0["FAILED: suite already fails before the upgrade"]
    BASE -- pass --> UPG["upgrade"]
    UPG -- failed --> F1
    UPG -- ok --> LOOP{"attempt <= LLM_MAX_ATTEMPTS?"}
    LOOP -- yes --> REF["refactor (attempt n)"]
    REF -- "model rate limited" --> F2["QUEUED, BullMQ retries with backoff<br/>(FAILED after the last attempt)"]
    REF -- "other model error" --> F3["FAILED, not retried"]
    REF -- ok --> TEST["test (attempt n)"]
    TEST -- pass --> VAL["validate"]
    TEST -- "fail, output saved to volume" --> NEXT["attempt n + 1"] --> LOOP
    VAL -- pass --> PUB["publish"]
    VAL -- "fail, reason saved to volume" --> NEXT
    LOOP -- "no, attempts exhausted" --> F4["FAILED: tests or validation still failing"]
    PUB -- "no file changes" --> F5["FAILED: refactor produced no changes"]
    PUB -- "push or PR failed" --> F6["FAILED"]
    PUB -- ok --> DONE(["COMPLETED + PR URL"])
```

The phases above are a dependency job.
An `api_change` job skips `upgrade` unless it names that SDK.
The named release is a minimum.
A failing baseline says the suite already fails before the migration.
A manual migration can name those titles in `acceptedTestFailures`.
The baseline continues when the report names only those titles, and a later run fails when a new title appears.
A report that does not name each failure still stops the job.

Each phase is a fresh container from the same `synclab-sandbox` image, started with the phase name as its command.
State passes between phases only through the shared `/workspace` volume: the repository checkout in `/workspace/repo` and small state files in `/workspace/state` (release notes, the last test output, and the last validation failure).

#### Phase isolation

The same image also runs the phases of a repository scan (`clone`, then `scan`) and the change monitor's `classify`, so the table covers them too.

| Phase | Network | GitHub token | Model access | Runs repository code |
| --- | --- | --- | --- | --- |
| `prepare` | yes | yes | no | no |
| `install` | yes | **no** | no | **yes** (dependency install scripts) |
| `upgrade` | yes | **no** | no | **yes** (the new release's install scripts) |
| `refactor` | yes | no | yes | no |
| `test` | **none** | no | no | **yes** (the test suite, baseline and each attempt) |
| `validate` | **none** | no | no | no (only SyncLab's checks) |
| `publish` | yes | yes | no | no |
| `clone` | yes | yes | no | no |
| `scan` | **none** | no | no | no (only parses the checkout) |
| `classify` | yes | no | yes | no (gets only the text to classify) |

The token is only ever present in the phases that clone or push and run nothing but SyncLab's own code.
`install`, `upgrade`, and `test` spawn repository commands without the phase's job settings.
Those commands drop `SANDBOX_WORKSPACE`, `REPO_URL`, `REPO_FULL_NAME`, `DEPENDENCY_NAME`, `TARGET_VERSION`, `MIGRATION_KIND`, `API_CHANGE`, `TARGET_FILES`, `BRANCH_NAME`, `TEST_BASELINE`, `ACCEPTED_TEST_FAILURES`, `BASE_SHA`, `GITHUB_TOKEN`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, and every `LLM_`, `REFACTOR_`, and `VALIDATE_` variable.
Repository code can still write to the checkout on the volume, including its `.git` directory, so `publish` never runs git there: a planted hook, `core.fsmonitor` command or filter driver would otherwise run beside the token.

Every container also runs as the non-root `node` user, with all Linux capabilities dropped, `no-new-privileges`, a hard memory ceiling with swap disabled, a CPU quota, a PID limit, and a per-phase timeout.
The workspace is a named Docker volume, never a bind mount of the host filesystem.
These rules live in `server/api/src/worker/sandbox/container-options.ts`.

#### `prepare`

1. Writes the token to a git credential file in the container's home (never into the remote URL or the volume), then clones the repository (full clone, since GitHub rejects pushes from some shallow clones).
2. When the job names a dependency, resolves that package's GitHub repository from the npm registry and fetches the release notes for the target tag (`1.2.3` or `v1.2.3`).
   This is best effort; a migration without notes still runs.
   An API change that keeps its SDK does not fetch notes.
3. Reports the cloned commit, which the worker later hands to `publish`.

#### `install`

Installs dependencies with their lifecycle scripts, so packages that need a native build step work.
The package manager comes from the `packageManager` field in `package.json`, otherwise from the lockfile (`pnpm-lock.yaml`, `yarn.lock`, `package-lock.json`), otherwise npm (`server/sandbox/src/package-manager.ts`).
A lockfile is honoured exactly (`npm ci`, `pnpm install --frozen-lockfile`, `yarn install --frozen-lockfile` or `--immutable` for Yarn 2+).
pnpm and yarn run through corepack. An explicit `packageManager` pin selects that version. A repository with only `yarn.lock` keeps corepack's bundled Yarn 1.22.22; the image does not activate a newer Yarn as the default, because Yarn 4 rejects `--frozen-lockfile`.
The image prepares `yarn@1.22.22` and `yarn@4.5.0` under `/opt/corepack`, and the `corepack` wrapper copies that cache into `COREPACK_HOME` before running, so those two releases resolve when the test phase has no network and `COREPACK_HOME` is empty.
Other corepack downloads, and Yarn 2+'s package cache, still live on the volume.
An API-change job whose repository has no root `package.json` installs each package that contains an impacted file.
A dependency job, and an API-change job with a root `package.json`, still installs only that root.

#### Baseline `test`

Runs the test suite once on the version the repository already had, in the same directories as `install`.
If it fails, the job fails straight away: the suite cannot verify a migration, and every refactor attempt would be spent on a failure the model did not cause.

#### `upgrade`

Upgrades the migrated dependency with the detected package manager (`server/sandbox/src/upgrade.ts`).
An API-change job runs this phase only when it names the SDK the change requires.
That release is a minimum.
The phase installs it only when the installed SDK is older, and leaves a repository already on that release or a newer one unchanged.
An API-change upgrade visits the same directories as `install`, and upgrades a directory only when its `package.json` lists that SDK.
If none of those packages list it, the phase fails because the SDK is not a direct dependency, so the upgrade cannot succeed without installing anything.
- A dependency job requests the exact target version, so the suite runs against that version and not the newest one a range would allow.
- The package stays in the `package.json` section it was declared in, and an exact pin stays exact.
  A leading `v` in the version is stripped.
  npm, pnpm, and Yarn save an existing range as `^<version>`.
  Yarn installs the exact target first, then records the range against that target in the lockfile.
- If a package being upgraded does not list the dependency directly, or the version does not exist, the phase fails.
- The new release's install scripts run, since this phase has no token.

#### `refactor`

1. For a dependency job, walks the repository's `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs` and `.cjs` files, skipping `node_modules`, `dist`, `build` and similar directories.
2. Parses each file with Babel and keeps only the files that `import` or `require` the dependency (including deep imports such as `pkg/sub`), recording the imported names and the lines that use them.
   An API-change job sends the files from its impact record instead of this import scan.
   If an impacted file cannot be sent (over a limit below, or not a regular file inside the repository), the job fails before any model call, since `validate` would reject every attempt.
   A later attempt also sends source files named in the previous test output.
   Node's compiled path is read back to source: a `dist` `.js` file is the matching `src` `.ts` or `.tsx` when that file exists, and a `dist` `.jsx` file is the matching `src` `.tsx`.
   Paths in `node_modules`, outside the checkout, and symlinks are ignored.
   A cited file that is over the size or count limit is reported and skipped; that skip does not fail the attempt.
   Its prompt is the migration brief in [Self-Maintaining API](infra/Architecture/05%20-%20Self-Maintaining%20API.md#migration-and-validation).
3. Caps the work at `LLM_MAX_FILES` files of at most `LLM_MAX_FILE_BYTES` each, and reports anything it skipped.
4. Sends each candidate file to the configured model (`LLM_PROVIDER`, Gemini by default).
   Gemini answers with structured output `{changed, contents, reason}`.
   Claude answers with a one-sentence reason followed by the file in a fenced block over a streamed request, so the file needs no JSON escaping and a reply cut off at `max_tokens` is caught from the stop reason.
   A Claude refusal is retried server-side on Anthropic's default fallback model before the file is failed.
   For a dependency job, the prompt includes the dependency, target version, release notes, and the imported names and usage lines.
   On a retry, the prompt also includes the previous failing test output, or the validation failure when the suite passed and a check did not.
   The model returns the complete file rather than a diff, because diffs fail to apply too often.
5. Writes back only files the model actually changed.

#### `test`

Runs the package manager's `test` script in each directory `install` used, with no network and no credentials, and saves the output to the volume so the next `refactor` attempt can correct itself.
When more than one package is tested, that file is the last package's output.
A failing run also drops any validation failure left by the previous attempt, since this attempt never reached validation.

#### `validate`

Runs after a test attempt passes, and only then, for both dependency jobs and API-change jobs.
It loads every check module in `server/sandbox/src/validate/checks` and passes when none of them reports a problem.
The typecheck runs only when the job names the SDK package and version the change requires (`dependencyName` and `targetVersion`).
For a change found in a versioned Anthropic or OpenAI SDK changelog entry, the worker records that release's package and version when it queues the job.
It also derives them when running an older queued job that has no SDK metadata.
A change from an API release note, deprecation page, or OpenAPI spec keeps the installed SDK unless the job explicitly names a required version.
An API-change job typechecks each directory from `projectDirectories`: the repository root, or, when the root has no `package.json`, each package that contains an impacted file.
Any other job that reaches this check typechecks only the repository root.
A directory whose `package.json` exists and does not list the SDK is skipped, including when that package has a `tsconfig.json`.
A directory with no `package.json` still has to have the required SDK installed, so a JavaScript repository is held to the same minimum.
The named version is a minimum.
The check fails without compiling when that SDK is missing or older.
A directory with no `tsconfig.json` skips compilation once the installed SDK is that release or newer, and compiles with that directory's TypeScript compiler when a `tsconfig.json` is present.
The worker passes each check the JSON it builds in `server/api/src/worker/sandbox/validation-context/`, and a check adds its own keys in its own file there.
A failed check is written to the volume and the next `refactor` attempt reads it.
The container has no network and no token, so a check cannot call a provider.

A check that compares against the tree as cloned also records a baseline.
The phase runs once with `VALIDATE_BASELINE=true` right after `prepare`, before any repository code can write to the volume.
It saves the baselines to the volume and reports their SHA-256 digest, which the worker hands to every later `validate` run in `VALIDATE_BASELINE_DIGEST`.
Repository code can rewrite the file, so a later run trusts it only while the digest matches, and fails otherwise.

The `rescan` check scans the migrated tree with the same scanner as a repository scan, and matches it with the same rules as impact analysis:
- The change being migrated must be gone.
  A literal match always fails.
  A match whose value is only known at runtime fails when that file had no earlier hit the scan can treat as the same call.
  For `param_removed` and `param_renamed`, an earlier hit of that change in that file counts at any confidence, so removing a literal parameter does not look like a new call when another field was already dynamic.
  Other kinds compare a runtime match only with earlier hits of the same confidence, so hiding a retired model in a variable still fails.
- No other confirmed retirement or removal (`model_retired`, `endpoint_removed`, `param_removed`, `param_renamed`) may be newly used: a file with more literal matches than before fails.
- A file that parsed before the migration and no longer does fails, since the scan cannot see its calls.

Only the source files the clone had are judged: install and test scripts can generate others, such as build output, which the migration neither wrote nor can fix.
A dependency job has no change being migrated, so it only gets the second rule and the third.

The first refactor attempt sends the files the impact record lists (`TARGET_FILES`). A retry can also send a source file the test output names, but not an unlisted file the suite never cites.
The default branch can move between the scan and the migration.
So the baseline run fails, before install and any model call, when the clone has a literal match of the change being migrated in a file the impact record does not list, and the job is not retried: every attempt would fail on a file the model never sees.

The `schema` check runs for an OpenAI API change.
The worker sends every operation of the newest OpenAI spec snapshot, with the parameter names it accepts and requires, and the files the migration rewrites.
The check scans the whole checkout, so a client imported from another file is still followed, and keeps the requests in those files whose request is an object literal: the SDK argument after any path parameters, or a raw HTTP call's body, including a body passed through `JSON.stringify`.
A request fails when it sends a key the new spec does not accept, which covers a removed parameter, when it leaves out a required field, or when no spec operation matches an SDK method or a raw URL with no runtime part.
A raw URL that fills a template with a literal id matches that operation when exactly one template fits, and an exact path is tried first so a static operation wins.
When several templates fit, none is used, so that call fails as an operation the spec does not have.
A body field declared by any of an operation's media types is accepted, and a field is required only when every media type requires it.
An array query parameter the spec names with a trailing `[]`, such as `include[]`, is matched by its name without the brackets.
A path parameter is passed positionally, so it is never required in the object, and an object with a spread is not failed for a missing field the spread may carry.
A const request object that later gains keys by assignment or `Object.assign` is likewise not failed for a missing field.
A request that is not a literal, an SDK method missing from the scanner's operation table, or a raw URL with a runtime part that matches no operation, is not checked.
An SDK argument whose keys are all per-request options is not checked when it leaves out no required field.
An incomplete one is still not checked when the operation's only required fields are path parameters, unless the call is a POST, PUT, or PATCH whose path has no template and the spec lists a parameter that is not a path parameter.
Before the monitor has stored an OpenAI spec, and for every other job, the check has nothing to reject.

#### `publish`

1. Checks `REPO_FULL_NAME` is exactly `owner/repo` before doing anything else, and refuses to publish unless the checkout is a real directory directly inside the workspace, not a symlink, before any credentials are written.
2. Clones the repository afresh into the container's own temporary directory and checks out the worker's branch at the commit `prepare` cloned, so the branch is based on what was tested even if the default branch has moved.
   A dependency job uses `synclab/<dependency>-<version>`.
   An API-change job uses `synclab/api-<provider>-<subject>-<eight characters of the change id>`, where the subject is a slug of the changed field, operation, or kind.
3. Copies the working tree from the volume onto that clone, skipping `.git` and `node_modules`, and removes tracked files the earlier phases deleted.
   Symlinks are recreated, never followed, and a write that would resolve outside the clone is refused.
4. If nothing changed, reports `skipped` and the worker fails the job with `refactor produced no changes`.
5. Otherwise commits everything with hooks disabled, and force-pushes the branch so a retried job reuses it.
   The commit subject and pull request title are a single line of at most 120 characters.
   A dependency upgrade includes the `package.json` and lockfile bump in that commit.
   An API-change commit and pull request are titled as described in [Self-Maintaining API](infra/Architecture/05%20-%20Self-Maintaining%20API.md#migration-and-validation).
6. Opens a pull request against the repository's default branch, or returns the already open one for that branch.

#### Phase result protocol

Each container prints one final line, `##SYNCLAB_RESULT##{json}`, describing `{phase, ok, error, steps, data}`.
The worker scans the logs from the end, so repository output that happens to contain the sentinel cannot shadow the real result.
If the phase exits with no result line, the raw log becomes the failure record. A job-lock abort during the wait throws that abort reason instead, so the attempt stays `QUEUED` while attempts remain, is `FAILED` only on the final attempt, and keeps publication pending. A model or test result stays as the phase reported it, including when that result is not retryable.

## Dashboard

`web/` is a Next.js app for watching migrations (Tailwind CSS, shadcn/ui, Magic UI and Aceternity UI components, light and dark themes).

| Route | Shows |
| --- | --- |
| `/` | The landing page, including for a signed-in visitor. Old dashboard filter links (`/?status`, `/?repo`, `/?q`) redirect to `/dashboard` |
| `/docs` | How a migration runs: triggers, the pipeline, sealed containers, retries, the dashboard, and a local run |
| `/dashboard` | Job counts per status that double as filters, the jobs running now, and a searchable job table |
| `/jobs/[id]` | One job's pipeline track, failure reason, and execution log. The stages, how an API-change job is titled, and which jobs can be retried are in [`web/README.md`](web/README.md#pages) |
| `/repositories` | Every repository the signed-in user's installations reach, with job totals and last activity |
| `/repositories/[id]` | Scanned API calls, latest scan status, the completed scan those calls come from, current impacts, migration links, and a manual scan action. The page is described in [`web/README.md`](web/README.md#pages) |
| `/api-changes` | The API change monitor's watched Anthropic and OpenAI sources, the breaking changes it found, and the [monitoring metrics](#api-monitoring-metrics), with a button to check every source now |
| `/operations` | System-wide queue depth, Docker creation latency, and LLM token usage, restricted to operations admins |
| `/migrations/new` | A form to pick a repository, one of its dependencies, and a target version, and optionally name tests that already fail, which starts a job through `POST /migrations` |
| `/settings` | GitHub sign-in, and the App installations the signed-in user can access (or an Install SyncLab button when there are none) |

Signed in, migration and repository pages read the API with the user's own GitHub token, and the API limits those answers to that user's repositories.
Which getters run, and which routes they call, is in [`web/README.md`](web/README.md#data).
Signed out, the migration, repository, and API-change pages show sample data shaped like the API's answers, with a prompt to sign in.
The operations page requires sign-in and authorization through the API's `OPERATIONS_ADMIN_LOGINS`; it never substitutes sample data.
The gateway also exposes these shared Redis metrics at authenticated `GET /operations` (JSON) and `GET /metrics` (Prometheus text).
Configuration, metric semantics, and a scrape example are in [`web/README.md`](web/README.md#operations).
See [`web/README.md`](web/README.md) for the environment variables that enable sign-in.

## API monitoring metrics

`GET /api-metrics` and Prometheus `GET /metrics` report changes detected, repositories with current impacts, and the time from detection to a successful API migration pull request.
The fields, access scope, and metric names are in [Self-Maintaining API](infra/Architecture/05%20-%20Self-Maintaining%20API.md#monitoring-endpoints).

## Data model

Schema: `server/api/prisma/schema.prisma`.

```mermaid
erDiagram
    REPOSITORIES ||--o{ MIGRATION_JOBS : "has many"
    MIGRATION_JOBS ||--o{ EXECUTION_LOGS : "has many"
    REPOSITORIES ||--o{ REPOSITORY_SCANS : "has many"
    REPOSITORY_SCANS ||--o{ API_USAGES : "finds"
    API_PROVIDERS ||--o{ API_USAGES : "is called by"
    API_PROVIDERS ||--o{ API_SOURCES : "is watched through"
    API_SOURCES ||--o{ API_SOURCE_SNAPSHOTS : "changed as"
    API_SOURCE_SNAPSHOTS ||--o{ BREAKING_CHANGES : "evidences"
    BREAKING_CHANGES ||--o{ API_IMPACTS : "affects"
    BREAKING_CHANGES ||--o{ MIGRATION_JOBS : "is fixed by"
    REPOSITORIES ||--o{ API_IMPACTS : "is affected by"

    REPOSITORIES {
        uuid id PK
        bigint github_repo_id UK
        varchar full_name
        bigint installation_id
        timestamptz created_at
    }

    MIGRATION_JOBS {
        uuid id PK
        uuid repository_id FK
        varchar kind "dependency or api_change"
        varchar dependency_name "dependency jobs only, nullable"
        varchar target_version "dependency jobs only, nullable"
        uuid breaking_change_id FK "api_change jobs only, nullable"
        varchar status "QUEUED, IN_PROGRESS, PUBLISHING, CANCELLED, COMPLETED, FAILED"
        boolean publication_pending
        uuid restart_token
        uuid run_token
        int attempts_started
        varchar pull_request_url
        text error_message
        timestamptz created_at
        timestamptz updated_at
    }

    EXECUTION_LOGS {
        uuid id PK
        uuid job_id FK
        varchar step "STARTED, CLONE, CHANGELOG, INSTALL, BASELINE, UPGRADE, REFACTOR, TEST, VALIDATE, PR, SKIPPED, FAILED, CANCELLED, RESTARTED"
        text output
        timestamptz created_at
    }

    API_PROVIDERS {
        uuid id PK
        varchar slug UK "anthropic, openai"
    }

    REPOSITORY_SCANS {
        uuid id PK
        uuid repository_id FK
        varchar trigger "installation, push, manual"
        varchar status "QUEUED, IN_PROGRESS, COMPLETED, FAILED"
        uuid queued_for UK "set while waiting"
        varchar commit_sha
        text error_message
        text output
    }

    API_USAGES {
        uuid id PK
        uuid scan_id FK
        uuid provider_id FK
        varchar file
        int line
        varchar style "sdk, http"
        varchar method "beta.messages.stream"
        varchar operation "POST /v1/messages"
        text_array params
        text_array model_ids
        boolean dynamic
    }

    API_SOURCES {
        uuid id PK
        uuid provider_id FK
        varchar kind "deprecations, spec, release_notes, sdk_changelog"
        varchar url
        timestamptz last_checked_at
        text last_error
    }

    API_SOURCE_SNAPSHOTS {
        uuid id PK
        uuid source_id FK
        varchar content_hash
        text content
        timestamptz fetched_at
    }

    BREAKING_CHANGES {
        uuid id PK
        uuid provider_id FK
        uuid snapshot_id FK
        varchar kind "model_retired, endpoint_removed, ..."
        varchar operation
        varchar field
        varchar replacement
        date effective_at
        varchar section
        text evidence
        varchar status "detected, confirmed, dismissed"
        varchar subject_key
    }

    API_IMPACTS {
        uuid id PK
        uuid breaking_change_id FK
        uuid repository_id FK
        varchar confidence "confirmed, possible"
        text_array files
    }
```

A dependency job is unique on `(repository_id, dependency_name, target_version)`, which is what makes those triggers idempotent.
An `api_change` job is unique on `(repository_id, breaking_change_id)` and points at the change, because impact rows are replaced on every recompute.
Deleting a breaking change deletes its jobs.
A check in `server/api/prisma/migrations/20261023000000_api_change_sdk/migration.sql` requires a dependency job to have both dependency fields and no breaking change, and an API-change job to have a breaking change with both dependency fields or neither.
`execution_logs` is append-only and cascades on job deletion.
`repository_scans.queued_for` holds the repository id only while a scan waits to start, so its unique index allows one waiting scan per repository.
`api_usages` cascades on scan deletion, and a repository's current usage is that of its newest completed scan.
Only the newest completed scan of a repository keeps its `api_usages`; completing a scan deletes those of older completed scans, while the `repository_scans` rows stay as history.
`api_source_snapshots` gets a row only when a source's extracted text changes, and `breaking_changes` is unique on `(provider_id, kind, subject_key)`, so reading the same retirement again updates it instead of adding one.
`api_impacts` is unique on `(breaking_change_id, repository_id)` and holds the files a confirmed change affects in that repository.

## Job operations

The dashboard shows 25 jobs per page and keeps status, repository and search filters in pagination links.
`GET /migrations` accepts `limit` (1 to 500) and `offset` (0 to 1,000,000), ordered by creation time and job ID descending.
Job details show the job ID, migration type and persisted number of worker attempts started.

`POST /migrations/:id/cancel` cancels queued or running jobs for callers with repository write, maintain or admin permission, or a service token.
Repeated cancellation succeeds without adding another audit log.
A running sandbox finishes its current phase, then cleans up without starting another phase.
An atomic transition to `PUBLISHING` closes cancellation before pull-request creation; finished or publishing jobs return 409 on cancellation.
Cancelled jobs remain in history and are skipped on queue redelivery and automatic triggers.
Repository writers can explicitly restart a cancelled dependency or API-change job with **Restart migration**, through `POST /migrations/:id/restart`.
Restart reuses the same job and retains its earlier execution logs.
The `RESTARTED` log is written after that queue add succeeds for this restart token, while the status is `QUEUED`, `IN_PROGRESS`, or `PUBLISHING`.
A failed queue add leaves the job cancelled and the page shows `Could not queue restart. Try again.`
Publishing redelivery preserves the publishing state, and per-attempt tokens prevent a stale worker from overwriting a newer attempt's state.
A PostgreSQL advisory session lock serializes worker attempts for each job, and recovery removes orphan sandbox containers from the previous attempt before starting another.
Publication uncertainty survives exhausted retries, so a later retry reconciles the pull request before running again.
When that check finds no pull request, cancellation stays unavailable through the rerun and any backoff that follows.
While a `QUEUED` job still has publication pending, the page explains that cancellation is closed and does not offer Cancel.
Deploy the job-operations database migration before starting the updated gateway and worker.

## Failure handling and retries

BullMQ is configured with 3 attempts and exponential backoff starting at 2 minutes.
Only failures that could succeed on a later try are retried; everything else is thrown as an `UnrecoverableError` so a doomed migration does not spend the model quota three times.

| Failure | Job status | Retried by BullMQ |
| --- | --- | --- |
| Gemini or Anthropic rate limit (429, quota or resource exhausted) | `QUEUED` while retrying, then `FAILED` | yes |
| Anthropic API overloaded (529) | `QUEUED` while retrying, then `FAILED` | yes |
| Model provider not reachable (connection refused, reset or timed out) | `QUEUED` while retrying, then `FAILED` | yes |
| Other model errors (bad key, unknown model, malformed output) | `FAILED` | no |
| `GEMINI_API_KEY` or `ANTHROPIC_API_KEY` missing for the selected provider | `FAILED` | no |
| Clone, validation baseline, install or dependency upgrade failed | `FAILED` | no |
| Test suite already fails before the upgrade (a dependency job) or before the migration (an API-change job), and the job did not name each reported failure | `FAILED` | no |
| Tests or validation still failing after `LLM_MAX_ATTEMPTS` | `FAILED` | no |
| Refactor produced no changes | `FAILED` | no |
| Infrastructure errors (Docker, GitHub token, database) | while retrying, `QUEUED` after publication is reconciled, otherwise `PUBLISHING`; then `FAILED` | yes |
| Already `COMPLETED` or `CANCELLED` when claimed | unchanged | no (logged as `SKIPPED`) |

A final attempt marks the job `FAILED` only after it holds the job lock, and leaves publication pending set.
A connect failure, a lock another worker still holds, or a lock session that dies after this attempt has read a null run token leaves the row unchanged.
The worker does not apply a run token read after that session has died to a later owner.

A failed dependency job can also be retried by triggering the same repository, dependency and version again.
The **Retry migration** button on a failed dependency job does that, through `POST /migrations`.
Omitting `acceptedTestFailures` on that retry keeps the titles stored on the job. A new list replaces them.
A cancelled job uses **Restart migration** instead, described above, including an API-change job.
An API-change job is not queued again by its original trigger once it exists, including when it has `FAILED`.

## Repository layout

```text
SyncLab/
├── infra/Architecture/        design documents (Obsidian vault, Mermaid and Excalidraw)
├── web/                       Next.js dashboard for jobs, pipeline progress, execution logs, GitHub sign-in and manual migrations
├── server/
│   ├── docker-compose.yml     PostgreSQL 15 and Redis 7 for local development
│   ├── api/                   NestJS gateway and worker
│   │   ├── prisma/            schema and migrations
│   │   └── src/
│   │       ├── gateway/       webhook and manual trigger controllers, guards, enqueue service
│   │       ├── worker/        BullMQ processor, job claiming, Docker sandbox orchestration
│   │       ├── github/        GitHub App installation tokens and repository lookup
│   │       ├── config/        environment configuration
│   │       └── prisma/        Prisma client module
│   └── sandbox/               code that runs inside the sandbox containers
│       ├── Dockerfile
│       └── src/
│           ├── phases/        prepare, clone, install, upgrade, refactor, test, publish, scan, classify
│           ├── analysis/      Babel import and usage analysis
│           ├── llm/           Gemini and Claude models, refactor and classify chains, retryable error classification
│           ├── package-manager.ts  npm, pnpm and yarn detection and commands
│           └── upgrade.ts     dependency upgrade used by the upgrade phase
└── benchmarks/                validated migration cases, the sandbox benchmark runner and its results
```

## Getting started

Prerequisites: Node.js 22 or later, Docker, and a Gemini API key (the default provider) or an Anthropic API key.
For real repositories you also need a GitHub App (or a personal access token for local experiments).

```bash
# 1. Datastores
cd server
docker compose up -d

# 2. API: configuration, database, sandbox image
cd api
cp .env.example .env          # fill in GITHUB_WEBHOOK_SECRET, GitHub credentials, MIGRATIONS_API_TOKEN and GEMINI_API_KEY (or ANTHROPIC_API_KEY with LLM_PROVIDER=anthropic)
npm install
npx prisma migrate deploy
npm run sandbox:build         # builds synclab-sandbox:latest from ../sandbox

# 3. Run the gateway and a worker in one process
npm run start:dev
```

Queue a migration by hand:

```bash
curl -X POST http://localhost:3000/migrations \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $MIGRATIONS_API_TOKEN" \
  --data '{"repoFullName":"owner/repo","dependencyName":"lodash","targetVersion":"4.17.21"}'
```

To run jobs in parallel, start the gateway once and as many workers as the machine can hold (each sandbox may use 2 GB):

```bash
npm run start:gateway
npm run start:worker
npm run start:worker
```

Run the dashboard alongside the API (it uses port 3001, since the API takes 3000):

```bash
cd web
npm install
npm run dev                   # http://localhost:3001
```

See [`server/api/README.md`](server/api/README.md) for every environment variable, registering the GitHub App, signing a test webhook, and the full script list.

### Choosing a model provider

Two hosted providers are wired in: Gemini (`LLM_PROVIDER=gemini`, the default, with `GEMINI_API_KEY`, `gemini-3.1-pro-preview` by default) and Claude (`LLM_PROVIDER=anthropic` with `ANTHROPIC_API_KEY`, `claude-opus-5-5` by default).
Set `LLM_MODEL` to use another model from the same provider.

## Testing and benchmarks

```bash
cd server/api && npm run typecheck && npm test   # unit tests
cd server/api && npm run test:e2e                # signed webhook, no PostgreSQL or Redis needed
cd server/sandbox && npm test                    # phase and helper tests, no network or Docker
cd web && npm run lint && npm test && npm run build  # dashboard lint, unit tests, typecheck and production build
cd web && npm run test:e2e                       # dashboard in Chromium against the real API; needs Docker
```

`.github/workflows/verify.yml` runs these checks, plus the sandbox image build and a dependency review, on every pull request and on pushes to `main` and `develop`.

`benchmarks/` measures how often the real migration pipeline repairs a project after a breaking release.
It runs 60 validated cases across 33 npm packages through the worker's own sandbox driver and the production sandbox image: install, a baseline test, upgrade, then refactor and test up to 3 attempts.
Every case is proven valid first: its suite passes on the old version, fails after the upgrade alone, and passes with a reference fix.
The model sees only what production gives it, each case runs in a fresh Docker volume, and editing a test counts as a failure.
It calls a live model, so it is not part of CI.
It also has 7 API change cases (a retired model, a removed parameter and a replaced endpoint for each SDK, plus the Phase 9 case), which the run below predates; see [`benchmarks/README.md`](benchmarks/README.md#api-change-cases).

Latest run (2026-10-16 to 2026-10-17), success meaning the project's own test suite passes after the migration:

| Metric | Result |
| --- | --- |
| First-attempt test pass rate | 19/60 (31.7%) |
| Success rate after retries | 46/60 (76.7%) |
| Migration time (upgrade to last test) | mean 50.5s, median 9.0s, 90th percentile 136.5s |
| Failures | 11 `tests_failed`, 3 `no_changes` |

| Difficulty | Cases | First attempt | After retries |
| --- | --- | --- | --- |
| easy | 20 | 10 (50.0%) | 19 (95.0%) |
| medium | 21 | 7 (33.3%) | 13 (61.9%) |
| hard | 19 | 2 (10.5%) | 14 (73.7%) |

The run used Gemini Flash models on the free tier, whose small per-model daily quotas forced a mix: `gemini-3.5-flash-lite` (39), `gemini-3.5-flash` (5), `gemini-3.8-flash` (5), `gemini-3.7-flash` (5), `gemini-2.5-flash` (4), `gemini-3-flash-preview` (2).
The rates are therefore a blend across models, not one model's score, and the worker's default Gemini model (`gemini-3.1-pro-preview`) was not tested because the free tier does not include it.
See [`benchmarks/results/report.md`](benchmarks/results/report.md) for the methodology, per-model, per-category and per-package results, and limitations, and [`benchmarks/README.md`](benchmarks/README.md) to reproduce it.

## Current limitations and roadmap

Known gaps in the current implementation:

- Automatic dependency migrations need Dependabot or Renovate running on the repository; SyncLab does not watch npm itself.
  It opens its own pull request next to the bot's rather than pushing onto the bot's branch.
- Install scripts run without the GitHub token, so dependencies installed from private GitHub repositories or private registries cannot be fetched.
- A repository whose suite already fails is not migrated, unless a manual `POST /migrations` names those titles in `acceptedTestFailures`.
  Any other reported failure, or a report that does not name each failure, still stops the job.

Next phases from [`infra/Architecture/04 - Phased Rollout.md`](infra/Architecture/04%20-%20Phased%20Rollout.md):

- Auto-scaling worker deployment (for example, ECS or EKS).
- Pagination beyond the first 500 jobs in `GET /migrations`.

The external API-change workflow in Phases 5 to 9 is built: it scans connected repositories, monitors provider sources, analyzes impacts, migrates confirmed changes, and validates the result.
Phase 9 rescans the migrated tree after the suite passes, checks literal OpenAI requests against the new spec, and runs the typecheck described in the validate phase when the change names a required SDK release.
The Phase 9 benchmark proves a partial fix whose tests pass is rejected and the completed fix is accepted.
The API-change design and Phase 10 progress are in [`infra/Architecture/05 - Self-Maintaining API.md`](infra/Architecture/05%20-%20Self-Maintaining%20API.md) and [`infra/Architecture/04 - Phased Rollout.md`](infra/Architecture/04%20-%20Phased%20Rollout.md).
