import type { Metadata } from "next";
import { Fragment, Suspense, type CSSProperties } from "react";
import Link from "next/link";
import { CalendarX2, GitPullRequestArrow, RefreshCw, SquareTerminal, Webhook } from "lucide-react";

import { AccountMenu } from "@/components/account-menu";
import { GithubSignIn } from "@/components/github-sign-in";
import type { Viewer } from "@/components/signed-in";
import { LandingChrome } from "@/components/landing/landing-chrome";
import { CiFailure } from "@/components/landing/ci-failure";
import { LandingIntro } from "@/components/landing/landing-intro";
import styles from "@/components/landing/landing.module.css";
import { DebugFeatures, MigrationWorkflow, TechnologyStrip } from "@/components/landing/migration-workflow";
import { McpInstall } from "@/components/landing/mcp-install";
import { RepoRules } from "@/components/landing/repo-rules";
import { SandboxPhases } from "@/components/landing/sandbox-phases";
import { SectionLink } from "@/components/landing/section-link";
import { SiteFooter } from "@/components/landing/site-footer";
import { SiteHeader } from "@/components/landing/site-header";
import { TerminalHero } from "@/components/landing/terminal-hero";
import { Button } from "@/components/ui/button";
import { signInConfigured } from "@/lib/auth";
import { getSession } from "@/lib/session";
import { cn } from "@/lib/utils";

export const metadata: Metadata = {
  title: { absolute: "SyncLab: breaking changes, fixed in a pull request" },
};

/** Sign-in when the GitHub App is configured, otherwise the sample dashboard. */
function primaryAction() {
  return signInConfigured()
    ? { label: "Sign in with GitHub", href: "/auth/github?returnTo=%2Fdashboard" }
    : { label: "Open the dashboard", href: "/dashboard" };
}

function PrimaryAction({ className }: { className?: string }) {
  return signInConfigured() ? (
    <GithubSignIn returnTo="/dashboard" className={cn(styles.accentButton, className)} />
  ) : (
    <Button asChild size="lg" className={cn(styles.accentButton, className)}>
      <Link href="/dashboard">Open the dashboard</Link>
    </Button>
  );
}

function viewerOf(session: { login: string; name: string | null; avatarUrl: string }): Viewer {
  return { login: session.login, name: session.name, avatarUrl: session.avatarUrl };
}

/** Login, or the signed-in person. The cookie read stays inside Suspense. */
async function HeaderAccount() {
  const session = await getSession();
  if (!session) return <PrimaryAction />;
  return <AccountMenu viewer={viewerOf(session)} />;
}

async function Footer() {
  const session = await getSession();
  const action = session ? { label: "Open the dashboard", href: "/dashboard" } : primaryAction();
  return <SiteFooter action={action} />;
}

const HEADLINE = "Breaking changes, fixed in a pull request.";

const TRIGGERS = [
  { label: "Model retired", Icon: CalendarX2, color: "#f5c451" },
  { label: "Dependabot", Icon: GitPullRequestArrow, color: "#5ea8ff" },
  { label: "Renovate", Icon: RefreshCw, color: "#3fd0b6" },
  { label: "API change", Icon: Webhook, color: "#b18cff" },
  { label: "POST /migrations", Icon: SquareTerminal, color: "#ff6fa8", code: true },
];

export default function LandingPage() {
  return (
    <LandingIntro data-landing className={cn("dark", styles.page)}>
      <LandingChrome />
      <div className="intro-stagger">
        <SiteHeader
          links={
            <>
              <SectionLink section="how" className={styles.navLink}>
                How it works
              </SectionLink>
              <Link href="/docs" className={styles.navLink}>
                Docs
              </Link>
              {/* Without sign-in, the button beside it already opens the dashboard. */}
              {signInConfigured() && (
                <Link href="/dashboard" className={styles.navLink}>
                  Dashboard
                </Link>
              )}
            </>
          }
          action={
            <Suspense fallback={<PrimaryAction />}>
              <HeaderAccount />
            </Suspense>
          }
        />
      </div>

      <main id="main" tabIndex={-1} className="outline-none">
        <section aria-labelledby="hero-heading" className={styles.hero}>
          <TerminalHero />
          <div className={styles.heroCopy}>
            <h1 id="hero-heading" className={styles.headline}>
              {HEADLINE.split(" ").map((word, index, words) => (
                <Fragment key={index}>
                  <span className="intro-word" style={{ "--word": index } as CSSProperties}>
                    {word}
                  </span>
                  {index < words.length - 1 && " "}
                </Fragment>
              ))}
            </h1>
            <p className={cn("intro-fade", styles.subcopy)} style={{ "--delay": "500ms" } as CSSProperties}>
              SyncLab finds the broken calls, rewrites them, proves the fix with your own tests, and opens a PR for review.
            </p>
            <div className="intro-fade" style={{ "--delay": "650ms" } as CSSProperties}>
              <McpInstall />
            </div>
          </div>
          <div className={styles.triggers}>
            <h2 className="sr-only">What starts a migration</h2>
            <ul className={styles.triggerList}>
              {TRIGGERS.map(({ label, Icon, color, code }) => (
                <li key={label}>
                  <Icon size={18} color={color} aria-hidden />
                  {code ? <code>{label}</code> : label}
                </li>
              ))}
            </ul>
          </div>
        </section>

        <div className={styles.frame}>
          <div className={styles.gutter} aria-hidden />
          <CiFailure />
          <div className={styles.gutter} aria-hidden />
          <MigrationWorkflow />
          <div className={styles.gutter} aria-hidden />
          <SandboxPhases />
          <div className={styles.gutter} aria-hidden />
          <DebugFeatures />
          <div className={styles.gutter} aria-hidden />
          <RepoRules />
          <div className={styles.gutter} aria-hidden />
          <TechnologyStrip />
        </div>
      </main>
      <div className={styles.frame}>
        <Suspense fallback={<SiteFooter action={primaryAction()} />}>
          <Footer />
        </Suspense>
      </div>
    </LandingIntro>
  );
}
