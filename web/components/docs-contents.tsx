"use client";

import { useEffect, useState } from "react";

import { DOC_SECTIONS } from "@/lib/docs";
import styles from "@/app/docs/docs.module.css";

/** The contents column. The link for the section in view stays highlighted. */
export function DocsContents() {
  const [current, setCurrent] = useState(DOC_SECTIONS[0].slug);
  useEffect(() => {
    const sections = DOC_SECTIONS.map((section) => document.getElementById(section.slug)).filter((section) => section !== null);
    const latest = new Map<Element, IntersectionObserverEntry>();
    const last = sections[sections.length - 1];
    const readingLine = 96;

    const choose = () => {
      const intersecting: HTMLElement[] = [];
      for (const section of sections) {
        if (latest.get(section)?.isIntersecting) intersecting.push(section);
      }
      if (intersecting.length === 0) return;

      const root = document.documentElement;
      const viewport = root.clientHeight;
      const atEnd = root.scrollHeight > viewport && window.scrollY + viewport >= root.scrollHeight - 2;
      if (atEnd && last && intersecting.includes(last)) {
        setCurrent(last.id);
        return;
      }

      let active = intersecting[0];
      for (const section of intersecting) {
        if (section.getBoundingClientRect().top <= readingLine) active = section;
      }
      setCurrent(active.id);
    };

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) latest.set(entry.target, entry);
        choose();
      },
      { rootMargin: "-96px 0px 0px 0px", threshold: [0, 0.25, 0.6] },
    );
    sections.forEach((section) => observer.observe(section));
    window.addEventListener("scroll", choose, { passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", choose);
    };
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
