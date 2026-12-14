import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";

import styles from "./docs.module.css";

export const metadata: Metadata = { title: "Docs" };

function Section({ slug, title, children }: { slug: string; title: string; children: ReactNode }) {
  return (
    <section id={slug} aria-labelledby={`${slug}-heading`} className={styles.section}>
      <h2 id={`${slug}-heading`}>{title}</h2>
      {children}
    </section>
  );
}

export default function DocsPage() {
  return (
    <article>
      <header className={styles.intro}>
        <h1>Documentation</h1>
        <p>
          SyncLab is an autonomous API migration agent. When a dependency ships a breaking release, or a watched
          provider API changes, SyncLab rewrites the affected code, proves the change with the repository&apos;s own test
          suite, and opens a pull request for a human to review.
        </p>
      </header>

      <Section slug="introduction" title="Introduction">
        <p>
          The gateway and workers are the same NestJS application. <code>APP_ROLE=all</code>, the default, runs both in
          one process, and the getting-started steps run that process and the dashboard on one machine. Separate worker
          processes are optional.
        </p>
        <ul>
          <li>
            The <strong>gateway</strong> receives a trigger, records a migration job in PostgreSQL, and enqueues it on a
            BullMQ queue in Redis.
          </li>
          <li>
            A <strong>worker</strong> claims the job and runs each step in its own short-lived Docker container, over one
            shared volume.
          </li>
          <li>
            The <strong>dashboard</strong> shows every job, where it is in the pipeline, and its execution log.
          </li>
        </ul>
        <p>
          The repository&apos;s own code never runs on the server that orchestrates the work. Install and upgrade run it
          in a container that has network access and no credentials. The test suite runs with neither network nor
          credentials.
        </p>
      </Section>

      <Section slug="how-it-works" title="How it works">
        <ol>
          <li>A trigger arrives: a signed webhook, a breaking change in a watched API, or a request to the API.</li>
          <li>The gateway records the job and puts it on the queue.</li>
          <li>The worker runs prepare, a validation baseline, install, and only then the baseline test.</li>
          <li>
            A dependency job runs <code>upgrade</code> before the refactor, test, and validate loop. An API-change job
            runs <code>upgrade</code> only when a required SDK release is recorded. The rewrite is that loop, not a
            substitute for upgrade.
          </li>
          <li>
            Refactor sends the model each file that imports the dependency, before the post-upgrade suite has shown a
            failure.
          </li>
          <li>When the tests and the validation pass, it pushes a branch and opens a pull request.</li>
        </ol>
        <p>
          If the tests or the validation still fail, the worker asks the model to try again, up to the configured number
          of attempts. A repository whose tests already fail is cloned, installed, and run through the baseline suite,
          then the job fails without migrating.
        </p>
      </Section>

      <Section slug="triggers" title="Triggers">
        <p>Three things start a migration.</p>
        <ul>
          <li>
            <strong>Dependabot and Renovate.</strong> A signed <code>pull_request</code> webhook for an npm update.
            SyncLab reads the dependency and the exact version from the bot&apos;s pull request, and opens its own pull
            request next to the bot&apos;s rather than pushing onto the bot&apos;s branch.
          </li>
          <li>
            <strong>A watched API change.</strong> When a breaking change in the Anthropic or OpenAI API is confirmed to
            affect a repository, one <code>api_change</code> job is queued for that repository. A change recorded as{" "}
            <code>behavior_changed</code> is kept and never queued.
          </li>
          <li>
            <strong>
              <code>POST /migrations</code>.
            </strong>{" "}
            An authenticated request naming a repository, a dependency, and a target version. The dashboard&apos;s New
            migration form sends exactly this.
          </li>
        </ul>
        <p>
          A webhook is checked over the raw request body with a constant-time comparison, so a forged payload is
          rejected. Grouped updates, other ecosystems, subdirectories, forks, and anything not authored by the bot are
          ignored.
        </p>
        <p>
          Two deliveries of the same update cannot both create a job. A redelivered webhook never opens a second pull
          request, but a dependency job that previously failed is queued again.
        </p>
      </Section>

      <Section slug="the-pipeline" title="The pipeline">
        <p>
          Every dependency migration runs these phases, in this order, each in a fresh container. A baseline{" "}
          <code>validate</code> runs after <code>prepare</code> and before <code>install</code>.
        </p>
        <div className={styles.tableWrap}>
          <table>
            <thead>
              <tr>
                <th>Phase</th>
                <th>What it does</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <code>prepare</code>
                </td>
                <td>Clones the repository and fetches the release notes.</td>
              </tr>
              <tr>
                <td>
                  <code>validate</code>
                </td>
                <td>Records a baseline of the cloned tree, before install runs any repository code.</td>
              </tr>
              <tr>
                <td>
                  <code>install</code>
                </td>
                <td>Installs the dependencies, so the baseline test runs against a real checkout.</td>
              </tr>
              <tr>
                <td>
                  <code>test</code>
                </td>
                <td>
                  Runs the suite on the current version. A suite that already fails stops the job, unless the migration
                  named each reported failure.
                </td>
              </tr>
              <tr>
                <td>
                  <code>upgrade</code>
                </td>
                <td>
                  Installs the exact target version, not whatever the newest version in a range would be. npm, pnpm, and
                  yarn save an existing range as <code>^&lt;version&gt;</code>. Yarn installs the exact target first,
                  then records that range against the target in the lockfile.
                </td>
              </tr>
              <tr>
                <td>
                  <code>refactor</code>
                </td>
                <td>
                  Sends the model each file that imports the dependency, before the post-upgrade suite has shown a
                  failure. The classify phase calls a model too.
                </td>
              </tr>
              <tr>
                <td>
                  <code>test</code>
                </td>
                <td>Runs the suite again. Failures go back to the model for another attempt.</td>
              </tr>
              <tr>
                <td>
                  <code>validate</code>
                </td>
                <td>Checks the result without running the repository&apos;s code.</td>
              </tr>
              <tr>
                <td>
                  <code>publish</code>
                </td>
                <td>Pushes a branch and opens the pull request. The job is marked completed with the pull request URL.</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p>
          An API-change job points at the breaking change. It runs <code>upgrade</code> when it names an SDK that a
          package declares, and that release is a minimum. Without that SDK, it stores no dependency name or version and
          skips <code>upgrade</code>.
        </p>
        <p>
          Two hosted model providers are wired in: Gemini, the default, and Claude. Set <code>LLM_PROVIDER</code> to{" "}
          <code>gemini</code> or <code>anthropic</code>, and <code>LLM_MODEL</code> to use another model from the same
          provider.
        </p>
      </Section>

      <Section slug="sealed-containers" title="Sealed containers">
        <p>
          Each phase gets exactly the access it needs, and nothing is shared between reasons. Having the network does not
          grant the token, and running repository code grants neither.
        </p>
        <div className={styles.tableWrap}>
          <table>
            <thead>
              <tr>
                <th>Phase</th>
                <th>Network</th>
                <th>GitHub token</th>
                <th>Runs repository code</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <code>prepare</code>
                </td>
                <td>Yes</td>
                <td>Yes</td>
                <td>No</td>
              </tr>
              <tr>
                <td>
                  <code>install</code>
                </td>
                <td>Yes</td>
                <td>No</td>
                <td>Yes, the install scripts</td>
              </tr>
              <tr>
                <td>
                  <code>upgrade</code>
                </td>
                <td>Yes</td>
                <td>No</td>
                <td>Yes, the new release&apos;s install scripts</td>
              </tr>
              <tr>
                <td>
                  <code>refactor</code>
                </td>
                <td>Yes</td>
                <td>No</td>
                <td>No</td>
              </tr>
              <tr>
                <td>
                  <code>test</code>
                </td>
                <td>None</td>
                <td>No</td>
                <td>Yes, the test suite</td>
              </tr>
              <tr>
                <td>
                  <code>validate</code>
                </td>
                <td>None</td>
                <td>No</td>
                <td>No</td>
              </tr>
              <tr>
                <td>
                  <code>publish</code>
                </td>
                <td>Yes</td>
                <td>Yes</td>
                <td>No</td>
              </tr>
              <tr>
                <td>
                  <code>clone</code>
                </td>
                <td>Yes</td>
                <td>Yes</td>
                <td>No</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p>
          <code>prepare</code>, <code>clone</code>, and <code>publish</code> hold the GitHub token, and each runs
          SyncLab&apos;s own code. Install scripts and the test suite never run beside it.
        </p>
      </Section>

      <Section slug="failures-and-retries" title="Failures and retries">
        <p>
          BullMQ is configured with 3 attempts and exponential backoff starting at 2 minutes, so a transient failure runs
          once and is retried twice. Only a failure that could succeed on a later try is retried. Anything else fails
          immediately, so a doomed migration does not spend the model quota three times.
        </p>
        <div className={styles.tableWrap}>
          <table>
            <thead>
              <tr>
                <th>What happened</th>
                <th>Retried</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>The model provider rate-limits the request, is overloaded, or cannot be reached</td>
                <td>Yes</td>
              </tr>
              <tr>
                <td>Infrastructure fails: Docker, the GitHub token, or the database</td>
                <td>Yes</td>
              </tr>
              <tr>
                <td>The model key is missing or rejected, or the model is unknown</td>
                <td>No</td>
              </tr>
              <tr>
                <td>The clone, the install, or the upgrade fails</td>
                <td>No</td>
              </tr>
              <tr>
                <td>The test suite already fails before the migration, and the job did not name each reported failure</td>
                <td>No</td>
              </tr>
              <tr>
                <td>The tests or the validation still fail after the last attempt</td>
                <td>No</td>
              </tr>
              <tr>
                <td>The rewrite produces no changes</td>
                <td>No</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p>
          A failed dependency job can be run again from its page: the Retry migration button sends the same repository,
          dependency, and version through <code>POST /migrations</code>. An API-change job stays as it is once it exists,
          including when it has failed.
        </p>
      </Section>

      <Section slug="api-changes" title="API changes">
        <p>
          SyncLab watches the Anthropic and OpenAI APIs, reading each change from the provider&apos;s own pages. A change
          is recorded for every repository it could affect, and a job is queued only when both the impact and the change
          itself are confirmed.
        </p>
        <p>
          Sooner effective dates run first. A change with no effective date runs last among API-change jobs, and
          dependency jobs carry no queue priority, so they run ahead of all of them.
        </p>
        <p>
          After the suite passes, the migrated tree is scanned again. A migration is rejected when the change being
          migrated is still in use, when a file newly uses another confirmed retirement or removal, or when a file that
          parsed before the migration no longer does.
        </p>
      </Section>

      <Section slug="the-dashboard" title="The dashboard">
        <div className={styles.tableWrap}>
          <table>
            <thead>
              <tr>
                <th>Page</th>
                <th>What it shows</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <Link href="/dashboard">Dashboard</Link>
                </td>
                <td>Job counts per status, which double as filters, the jobs running now, and a searchable table.</td>
              </tr>
              <tr>
                <td>A job</td>
                <td>One job&apos;s pipeline track, its failure reason, and its execution log.</td>
              </tr>
              <tr>
                <td>
                  <Link href="/repositories">Repositories</Link>
                </td>
                <td>Every repository the signed-in user&apos;s installations reach, with job totals and last activity.</td>
              </tr>
              <tr>
                <td>
                  <Link href="/api-changes">API changes</Link>
                </td>
                <td>The watched Anthropic and OpenAI sources, and the breaking changes found, with a button to check now.</td>
              </tr>
              <tr>
                <td>
                  <Link href="/migrations/new">New migration</Link>
                </td>
                <td>A form to pick a repository, one dependency, and a target version.</td>
              </tr>
              <tr>
                <td>
                  <Link href="/settings">Settings</Link>
                </td>
                <td>GitHub sign-in, and the App installations the signed-in user can access.</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p>
          Signed in, the migration and repository pages read the API with the user&apos;s own GitHub token, and the API
          limits those answers to that user&apos;s repositories. Signed out, the migration and API-change pages show
          sample data shaped like the API&apos;s answers, with a prompt to sign in. The operations page requires sign-in
          and authorization through the API&apos;s <code>OPERATIONS_ADMIN_LOGINS</code>. Settings and the new-migration
          page show a sign-in prompt. None of those three substitutes sample data.
        </p>
      </Section>

      <Section slug="the-migrations-api" title="The migrations API">
        <p>
          The API takes a bearer token in <code>Authorization: Bearer &lt;token&gt;</code>. A user&apos;s token is
          resolved through GitHub to the repositories their installations reach, and every read and write is limited to
          those repositories. <code>MIGRATIONS_API_TOKEN</code> is a service credential for scripts and automation, and
          may act on any repository.
        </p>
        <pre>
          <code>{`curl -X POST http://localhost:3000/migrations \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer $MIGRATIONS_API_TOKEN" \\
  --data '{"repoFullName":"owner/repo","dependencyName":"lodash","targetVersion":"4.17.21"}'`}</code>
        </pre>
        <p>
          Reads are scoped the same way: <code>GET /migrations</code>, <code>GET /migrations/counts</code>,{" "}
          <code>GET /migrations/:id</code>, and <code>GET /repositories</code>. <code>GET /migrations</code> accepts{" "}
          <code>limit</code> from 1 to 500 and <code>offset</code> up to 1,000,000.
        </p>
      </Section>

      <Section slug="run-it-locally" title="Run it locally">
        <p>
          You need Node.js 22 or later, Docker, and a Gemini API key, which is the default provider, or an Anthropic API
          key. Real repositories also need a GitHub App, or a personal access token for local experiments.
        </p>
        <pre>
          <code>{`# Datastores
cd server
docker compose up -d

# API: configuration, database, sandbox image
cd api
cp .env.example .env
npm install
npx prisma migrate deploy
npm run sandbox:build

# Gateway and worker in one process
npm run start:dev`}</code>
        </pre>
        <p>
          The <code>.env</code> needs <code>GITHUB_WEBHOOK_SECRET</code>, the GitHub credentials,{" "}
          <code>MIGRATIONS_API_TOKEN</code>, and <code>GEMINI_API_KEY</code> (or <code>ANTHROPIC_API_KEY</code> with{" "}
          <code>LLM_PROVIDER=anthropic</code>).
        </p>
        <p>
          To run jobs side by side, start the gateway once and as many workers as the machine can hold. Each sandbox may
          use 2 GB.
        </p>
        <pre>
          <code>{`cd server/api
npm run start:gateway
npm run start:worker
npm run start:worker`}</code>
        </pre>
        <p>Run the dashboard alongside the API. The dashboard uses port 3001, since the API takes 3000.</p>
        <pre>
          <code>{`cd web
npm install
npm run dev`}</code>
        </pre>
      </Section>

      <Section slug="limitations" title="Limitations">
        <ul>
          <li>
            Automatic migrations need Dependabot or Renovate running on the repository. SyncLab does not watch npm
            itself.
          </li>
          <li>
            Install scripts run without the GitHub token, so dependencies from private GitHub repositories or private
            registries cannot be fetched.
          </li>
          <li>
            A repository whose suite already fails is not migrated, unless a manual migration names those titles.
            Any other reported failure still stops the job.
          </li>
        </ul>
      </Section>
    </article>
  );
}
