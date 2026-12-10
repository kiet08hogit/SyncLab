import { codeToHtml } from "shiki";
import { CircleCheck, CircleX, FileCode2, GitPullRequestArrow, LoaderCircle } from "lucide-react";
import styles from "./landing.module.css";

const CHECKOUT = `import Stripe from "stripe";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);

export async function chargeCustomer(customer: string, amount: number) {
  const intent = await stripe.paymentIntents.create({
    customer,
    amount,
    currency: "usd",
    payment_method_types: ["card"],
    confirm: true,
  });
  return intent.status;
}`;

/** Illustrative: a major Stripe SDK bump breaking code nobody touched. */
const LOG = [
  { tone: "ok", text: "npm ci" },
  { tone: "ok", text: "npm run lint" },
  { tone: "fail", text: "npm test" },
  { tone: "err", text: "src/billing/checkout.ts:7:5 - error TS2353:" },
  { tone: "err", text: "'payment_method_types' does not exist in type" },
  { tone: "err", text: "'PaymentIntentCreateParams'." },
  { tone: "dim", text: "Test Suites: 1 failed, 4 passed, 5 total" },
] as const;

async function highlightCheckout() {
  "use cache";
  return codeToHtml(CHECKOUT, { lang: "typescript", theme: "github-dark-default" });
}

export async function CiFailure() {
  const highlighted = await highlightCheckout();

  return (
    <section aria-labelledby="ci-heading">
      <div className={styles.sectionHead}>
        <h2 id="ci-heading" className={styles.sectionTitle}>A dependency bump turns your CI red.</h2>
        <p className={styles.sectionLede}>
          Dependabot bumps <code>stripe</code> a major version, and code nobody touched stops compiling. SyncLab picks up the failure from there.
        </p>
      </div>
      <div className={styles.ciStage}>
        <div className={styles.editor}>
          <div className={styles.editorTab}>
            <FileCode2 aria-hidden />
            src/billing/checkout.ts
          </div>
          <div className={styles.editorCode} dangerouslySetInnerHTML={{ __html: highlighted }} />
        </div>
        <div className={styles.ciRun} role="group" aria-label="Example CI run">
          <div className={styles.ciHeader}>
            <span className={styles.ciDots} aria-hidden><i /><i /><i /></span>
            <span className={styles.ciTitle}>
              <GitPullRequestArrow aria-hidden />
              Bump stripe from 17.7.0 to 18.0.0
            </span>
            <span className={styles.ciBadge}>Failed</span>
          </div>
          <ol className={styles.ciLog}>
            {LOG.map((line, index) => (
              <li key={index} data-tone={line.tone}>
                {line.tone === "ok" && <CircleCheck aria-label="Passed" />}
                {line.tone === "fail" && <CircleX aria-label="Failed" />}
                <code>{line.text}</code>
              </li>
            ))}
          </ol>
          <div className={styles.ciFooter}>
            <LoaderCircle aria-hidden />
            SyncLab: migration queued for acme/billing
          </div>
        </div>
      </div>
      <p className={styles.ciNote}>Illustrative example</p>
    </section>
  );
}
