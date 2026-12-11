import type { ReactNode } from "react";
import Link from "next/link";
import { IconBrandGithub } from "@tabler/icons-react";

import { Mascot } from "@/components/mascot";
import styles from "./landing.module.css";

const REPOSITORY = "https://github.com/kiet08hogit/SyncLab";

/**
 * The bar shared by the landing page and the docs: the wordmark, the page's own
 * links, then the GitHub icon beside the primary action.
 */
export function SiteHeader({ links, action }: { links: ReactNode; action: ReactNode }) {
  return (
    <header className={styles.header}>
      <Link href="/" className={styles.brand}>
        <Mascot className="size-8 sm:size-9" />
        <span>SyncLab</span>
      </Link>
      <nav aria-label="Main" className={styles.nav}>
        {links}
        <div className={styles.navEnd}>
          <a href={REPOSITORY} className={styles.navIcon} aria-label="SyncLab on GitHub">
            <IconBrandGithub aria-hidden />
          </a>
          {action}
        </div>
      </nav>
    </header>
  );
}
