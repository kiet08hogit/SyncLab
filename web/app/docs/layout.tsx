import Link from "next/link";
import { IconBrandGithub } from "@tabler/icons-react";

import { Mascot } from "@/components/mascot";
import { DocsContents } from "@/components/docs-contents";
import styles from "./docs.module.css";

const REPOSITORY = "https://github.com/kiet08hogit/SyncLab";

/** The docs chrome: the landing header, plus a contents column that follows the reader. */
export default function DocsLayout({ children }: LayoutProps<"/docs">) {
  return (
    <div className={styles.docs}>
      <header className={styles.header}>
        <Link href="/" className={styles.brand}>
          <Mascot className="size-8" />
          <span>SyncLab</span>
        </Link>
        <nav aria-label="Main" className={styles.nav}>
          <Link href="/#how">How it works</Link>
          <Link href="/docs" aria-current="page">
            Docs
          </Link>
          <div className={styles.navEnd}>
            <a href={REPOSITORY} className={styles.navIcon} aria-label="SyncLab on GitHub">
              <IconBrandGithub aria-hidden />
            </a>
            <Link href="/dashboard" className={styles.dashboard}>
              Open the dashboard
            </Link>
          </div>
        </nav>
      </header>
      <div className={styles.frame}>
        <DocsContents />
        <main id="main" tabIndex={-1} className={styles.main}>
          {children}
        </main>
      </div>
    </div>
  );
}
