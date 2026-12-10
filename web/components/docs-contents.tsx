"use client";

import { useEffect, useState } from "react";

import { DOC_SECTIONS } from "@/lib/docs";
import styles from "@/app/docs/docs.module.css";

/** The contents column. The link for the section in view stays highlighted. */
export function DocsContents() {
  const [current, setCurrent] = useState(DOC_SECTIONS[0].slug);
  useEffect(() => {
    const sections = DOC_SECTIONS.map((section) => document.getElementById(section.slug)).filter((section) => section !== null);
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((entry) => entry.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
        if (visible) setCurrent(visible.target.id);
      },
      { rootMargin: "-96px 0px -55% 0px", threshold: [0, 0.25, 0.6] },
    );
    sections.forEach((section) => observer.observe(section));
    return () => observer.disconnect();
  }, []);

  const groups = [...new Set(DOC_SECTIONS.map((section) => section.group))];
  return (
    <nav aria-label="Docs" className={styles.contents}>
      {groups.map((group) => (
        <div key={group}>
          <h2>{group}</h2>
          <ul>
            {DOC_SECTIONS.filter((section) => section.group === group).map((section) => (
              <li key={section.slug}>
                <a href={`#${section.slug}`} aria-current={section.slug === current ? "true" : undefined}>
                  {section.title}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}
