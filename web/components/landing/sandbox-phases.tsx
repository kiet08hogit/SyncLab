import { Check, Lock, Minus } from "lucide-react";

import styles from "./landing.module.css";

/** From the README's phase isolation table: the dependency migration pipeline only. */
const PHASES = [
  { name: "prepare", network: true, token: true, repoCode: false },
  { name: "install", network: true, token: false, repoCode: true },
  { name: "upgrade", network: true, token: false, repoCode: true },
  { name: "refactor", network: true, token: false, repoCode: false },
  { name: "test", network: false, token: false, repoCode: true },
  { name: "validate", network: false, token: false, repoCode: false },
  { name: "publish", network: true, token: true, repoCode: false },
];

function Cell({ on, sealed, label }: { on: boolean; sealed?: boolean; label: string }) {
  if (sealed) {
    return (
      <span className={styles.cell} data-sealed>
        <Lock aria-hidden /> None
      </span>
    );
  }
  return (
    <span className={styles.cell} data-on={on}>
      {on ? <Check aria-hidden /> : <Minus aria-hidden />}
      {on ? label : "No"}
    </span>
  );
}

export function SandboxPhases() {
  return (
    <section aria-labelledby="sandbox-heading">
      <div className={styles.sectionHead}>
        <h2 id="sandbox-heading" className={styles.sectionTitle}>
          Your code runs sealed off.
        </h2>
      </div>
      <div className={styles.split}>
        <div className={styles.phaseCard}>
          <table className={styles.phaseTable}>
            <caption>One container per phase</caption>
            <thead>
              <tr>
                <th scope="col">Phase</th>
                <th scope="col">Network</th>
                <th scope="col">GitHub token</th>
                <th scope="col">Runs your code</th>
              </tr>
            </thead>
            <tbody>
              {PHASES.map((phase) => (
                <tr key={phase.name} data-sealed={phase.network ? undefined : ""}>
                  <th scope="row">{phase.name}</th>
                  <td>
                    <Cell on={phase.network} sealed={!phase.network} label="Yes" />
                  </td>
                  <td>
                    <Cell on={phase.token} label="Yes" />
                  </td>
                  <td>
                    <Cell on={phase.repoCode} label="Yes" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className={styles.splitCopy}>
          <h3>The container that runs your tests can&apos;t reach anything.</h3>
          <p>
            Every phase runs in its own short-lived Docker container on a shared volume.
            Your test suite runs with no network and no credentials, and the GitHub token only exists in the phases where SyncLab&apos;s own code clones or pushes.
          </p>
        </div>
      </div>
    </section>
  );
}
