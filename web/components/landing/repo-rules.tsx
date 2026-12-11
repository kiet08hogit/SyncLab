"use client";

import { useState, type ComponentType } from "react";
import { FlaskConical, FolderGit2, Package, Plug, Zap, type LucideIcon } from "lucide-react";
import { IconBrandNextjs, IconBrandOpenai, IconBrandReact, IconBrandStripe, IconBrandTwilio } from "@tabler/icons-react";
import { ClaudeMark, SalesforceMark, type MarkProps } from "./brand-marks";
import landing from "./landing.module.css";
import styles from "./repo-rules.module.css";

type Provider = { label: string; Icon: ComponentType<MarkProps>; color: string };
type Rule = { name: string; kind: string; detail: string };
type Tab = "triggers" | "packages" | "checks";

const OPENAI: Provider = { label: "OpenAI", Icon: IconBrandOpenai, color: "#ededef" };
const CLAUDE: Provider = { label: "Claude", Icon: ClaudeMark, color: "#d97757" };
const STRIPE: Provider = { label: "Stripe", Icon: IconBrandStripe, color: "#8f8aff" };
const SALESFORCE: Provider = { label: "Salesforce", Icon: SalesforceMark, color: "#2fb5ec" };
const TWILIO: Provider = { label: "Twilio", Icon: IconBrandTwilio, color: "#f5525f" };
const REACT: Provider = { label: "React", Icon: IconBrandReact, color: "#61dafb" };
const NEXT: Provider = { label: "Next.js", Icon: IconBrandNextjs, color: "#ededef" };

const TRIGGERS: Rule[] = [
  { name: "Dependabot", kind: "Webhook", detail: "Version bumps from Dependabot pull requests" },
  { name: "Renovate", kind: "Webhook", detail: "Version bumps from Renovate pull requests" },
  { name: "API change", kind: "Monitor", detail: "Breaking changes announced by a provider" },
  { name: "POST /migrations", kind: "API", detail: "Migrations started from your own tooling" },
];

const CHECKS: Rule[] = [
  { name: "npm ci", kind: "Install", detail: "Installs dependencies, with network" },
  { name: "npm run lint", kind: "Check", detail: "Runs sealed, no network" },
  { name: "npm test", kind: "Check", detail: "Runs sealed, no network" },
  { name: "npm run build", kind: "Check", detail: "Runs sealed, no network" },
];

type Repository = {
  name: string;
  path: string;
  providers: Provider[];
  packages: Rule[];
  on: Record<Tab, string[]>;
};

const REPOSITORIES: Repository[] = [
  {
    name: "acme/web",
    path: "/web",
    providers: [REACT, NEXT],
    packages: [
      { name: "next", kind: "Major", detail: "15.5.4 -> 16.0.0" },
      { name: "react", kind: "Major", detail: "18.3.1 -> 19.2.0" },
      { name: "tailwindcss", kind: "Major", detail: "3.4.17 -> 4.1.0" },
    ],
    on: { triggers: ["Renovate", "POST /migrations"], packages: ["next", "react"], checks: ["npm ci", "npm test", "npm run build"] },
  },
  {
    name: "acme/crm",
    path: "/crm",
    providers: [SALESFORCE, TWILIO],
    packages: [
      { name: "jsforce", kind: "Major", detail: "2.0.0 -> 3.0.0" },
      { name: "twilio", kind: "Major", detail: "4.23.0 -> 5.0.0" },
      { name: "zod", kind: "Major", detail: "3.24.1 -> 4.0.0" },
    ],
    on: { triggers: ["Dependabot"], packages: ["jsforce", "twilio"], checks: ["npm ci", "npm test"] },
  },
  {
    name: "acme/payments",
    path: "/payments",
    providers: [STRIPE],
    packages: [
      { name: "stripe", kind: "Major", detail: "17.7.0 -> 18.0.0" },
      { name: "express", kind: "Major", detail: "4.21.2 -> 5.1.0" },
      { name: "uuid", kind: "Major", detail: "9.0.1 -> 11.0.0" },
    ],
    on: { triggers: ["Dependabot", "POST /migrations"], packages: ["stripe"], checks: ["npm ci", "npm run lint", "npm test"] },
  },
  {
    name: "acme/assistant",
    path: "/assistant",
    providers: [OPENAI, CLAUDE],
    packages: [
      { name: "openai", kind: "Major", detail: "5.23.0 -> 6.0.0" },
      { name: "@anthropic-ai/sdk", kind: "Minor", detail: "0.65.0 -> 0.66.0" },
      { name: "zod", kind: "Major", detail: "3.24.1 -> 4.0.0" },
    ],
    on: { triggers: ["Dependabot", "API change"], packages: ["openai", "@anthropic-ai/sdk"], checks: ["npm ci", "npm test"] },
  },
];

const TABS: { id: Tab; label: string; Icon: LucideIcon; caption: string }[] = [
  { id: "triggers", label: "Triggers", Icon: Zap, caption: "What starts a migration here" },
  { id: "packages", label: "Packages", Icon: Package, caption: "Packages this repository keeps current" },
  { id: "checks", label: "Checks", Icon: FlaskConical, caption: "What every fix has to pass" },
];

function rulesFor(repository: Repository, tab: Tab) {
  return tab === "triggers" ? TRIGGERS : tab === "packages" ? repository.packages : CHECKS;
}

export function RepoRules() {
  const [order, setOrder] = useState(() => REPOSITORIES.map((repository) => repository.name));
  const [tab, setTab] = useState<Tab>("triggers");
  const [settings, setSettings] = useState(() => Object.fromEntries(REPOSITORIES.map((repository) => [repository.name, repository.on])));
  const [fresh, setFresh] = useState<string | null>(null);

  const front = order[order.length - 1];
  const repository = REPOSITORIES.find((candidate) => candidate.name === front)!;
  const enabled = settings[front];

  function select(name: string) {
    setOrder((current) => [...current.filter((candidate) => candidate !== name), name]);
    setFresh(null);
  }

  function toggle(name: string) {
    const enable = !enabled[tab].includes(name);
    setSettings((current) => {
      const list = current[front][tab];
      const next = enable ? (list.includes(name) ? list : [...list, name]) : list.filter((item) => item !== name);
      return next === list ? current : { ...current, [front]: { ...current[front], [tab]: next } };
    });
    setFresh(enable ? name : null);
  }

  return (
    <section aria-labelledby="rules-heading">
      <div className={landing.sectionHead}>
        <h2 id="rules-heading" className={landing.sectionTitle}>Each repository, on its own terms.</h2>
        <p className={landing.sectionLede}>Pick what starts a migration, which packages stay current, and which checks a fix must pass, one repository at a time.</p>
      </div>
      <div className={styles.stage} data-repo-rules>
        <div className={styles.stack}>
          {order.map((name, index) => {
            const item = REPOSITORIES.find((candidate) => candidate.name === name)!;
            const depth = order.length - 1 - index;
            const on = settings[name];
            return (
              <div
                key={name}
                className={styles.card}
                data-depth={depth}
                style={{ top: (order.length - 1 - depth) * 30, insetInline: depth * 12, zIndex: index }}
              >
                <button
                  type="button"
                  className={styles.cardHeader}
                  aria-pressed={depth === 0}
                  aria-label={`Show ${name}`}
                  onClick={() => select(name)}
                >
                  <FolderGit2 aria-hidden />
                  <span>{name}</span>
                  <code>{item.path}</code>
                </button>
                <dl className={styles.facts} aria-hidden={depth > 0}>
                  <div>
                    <dt><Zap aria-hidden /> Triggers</dt>
                    <dd>{on.triggers.map((trigger) => <span key={trigger} className={styles.chip} data-fresh={depth === 0 && fresh === trigger}>{trigger}</span>)}</dd>
                  </div>
                  <div>
                    <dt><Plug aria-hidden /> Providers</dt>
                    <dd>
                      {item.providers.map(({ label, Icon, color }) => (
                        <span key={label} className={styles.logo} title={label}>
                          <Icon role="img" aria-label={label} style={{ color }} />
                        </span>
                      ))}
                    </dd>
                  </div>
                  <div>
                    <dt><Package aria-hidden /> Packages</dt>
                    <dd>{on.packages.map((pkg) => <code key={pkg} className={styles.chip} data-fresh={depth === 0 && fresh === pkg}>{pkg}</code>)}</dd>
                  </div>
                  <div>
                    <dt><FlaskConical aria-hidden /> Checks</dt>
                    <dd>{on.checks.map((check) => <code key={check} className={styles.chip} data-fresh={depth === 0 && fresh === check}>{check}</code>)}</dd>
                  </div>
                </dl>
              </div>
            );
          })}
        </div>

        <div className={styles.panel}>
          <div className={styles.panelHeader}>
            <FolderGit2 aria-hidden />
            <span>{repository.name}</span>
            <code>{repository.path}</code>
          </div>
          <div className={styles.tabs} role="tablist" aria-label={`${repository.name} settings`}>
            {TABS.map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                role="tab"
                id={`rules-tab-${id}`}
                aria-selected={tab === id}
                aria-controls="rules-panel"
                onClick={() => setTab(id)}
              >
                <Icon aria-hidden />
                {label}
              </button>
            ))}
          </div>
          <div className={styles.rules} role="tabpanel" id="rules-panel" aria-labelledby={`rules-tab-${tab}`}>
            <p className={styles.caption}>{TABS.find(({ id }) => id === tab)!.caption}</p>
            <ul>
              {rulesFor(repository, tab).map((rule) => {
                const on = enabled[tab].includes(rule.name);
                return (
                  <li key={rule.name}>
                    <span className={styles.kind} data-kind={rule.kind}>{rule.kind}</span>
                    <span className={styles.ruleText}>
                      <code>{rule.name}</code>
                      <small>{rule.detail}</small>
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={on}
                      aria-label={rule.name}
                      className={styles.switch}
                      onClick={() => toggle(rule.name)}
                    />
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      </div>
      <p className={styles.note}>Illustrative example</p>
    </section>
  );
}
