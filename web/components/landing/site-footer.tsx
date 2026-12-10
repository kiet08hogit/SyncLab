import Link from "next/link";
import { ArrowUpRight } from "lucide-react";

import { SectionLink } from "@/components/landing/section-link";

const REPOSITORY = "https://github.com/kiet08hogit/SyncLab";

type FooterLink =
  | { label: string; href: string; external?: boolean }
  | { label: string; section: string };

const COLUMNS: { title: string; links: FooterLink[] }[] = [
  {
    title: "Product",
    links: [
      { label: "Dashboard", href: "/dashboard" },
      { label: "New migration", href: "/migrations/new" },
      { label: "Repositories", href: "/repositories" },
    ],
  },
  {
    title: "Learn",
    links: [
      { label: "How it works", section: "how" },
      { label: "Docs", href: "/docs" },
    ],
  },
  {
    title: "Project",
    links: [
      { label: "Source on GitHub", href: REPOSITORY, external: true },
      { label: "Architecture", href: `${REPOSITORY}#readme`, external: true },
    ],
  },
];

/** The closing panel: one line, a framed action, and the site's links. */
export function SiteFooter({ action }: { action: { label: string; href: string } }) {
  return (
    <footer className="border-t border-[#272a30]">
      <div className="grid gap-14 px-5 pt-16 pb-14 sm:px-8 min-[900px]:grid-cols-[minmax(0,1fr)_auto]">
        <div className="flex flex-col items-start gap-7">
          <p className="max-w-xl font-[family-name:var(--font-satoshi)] text-4xl leading-[1.08] font-bold tracking-[-0.03em] text-balance text-white sm:text-5xl">
            Let the next breaking change arrive as a pull request.
          </p>
          <a
            href={action.href}
            className="inline-flex h-11 items-center gap-2 rounded-[6px] bg-[#365eff] px-5 font-medium text-white transition-colors hover:bg-[#4a6dff]"
          >
            {action.label}
            <ArrowUpRight aria-hidden className="size-4" />
          </a>
        </div>
        <nav aria-label="Footer" className="grid grid-cols-2 gap-x-12 gap-y-10 text-sm sm:grid-cols-3">
          {COLUMNS.map((column) => (
            <div key={column.title} className="flex flex-col gap-4">
              <h2 className="text-[#878c99]">{column.title}</h2>
              <ul className="flex flex-col gap-3">
                {column.links.map((link) => (
                  <li key={link.label}>
                    {"section" in link ? (
                      <SectionLink section={link.section} className="text-white/80 transition-colors hover:text-white">
                        {link.label}
                      </SectionLink>
                    ) : "external" in link ? (
                      <a href={link.href} className="text-white/80 transition-colors hover:text-white">
                        {link.label}
                      </a>
                    ) : (
                      <Link href={link.href} className="text-white/80 transition-colors hover:text-white">
                        {link.label}
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
      </div>
      <p className="border-t border-[#272a30] px-5 py-6 text-xs text-[#878c99] sm:px-8">All rights reserved by SyncLab</p>
    </footer>
  );
}
