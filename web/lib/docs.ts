export type DocSection = { slug: string; title: string; group: string };

export const DOC_SECTIONS: DocSection[] = [
  { slug: "introduction", title: "Introduction", group: "Start" },
  { slug: "how-it-works", title: "How it works", group: "Start" },
  { slug: "triggers", title: "Triggers", group: "Start" },
  { slug: "the-pipeline", title: "The pipeline", group: "The migration" },
  { slug: "sealed-containers", title: "Sealed containers", group: "The migration" },
  { slug: "failures-and-retries", title: "Failures and retries", group: "The migration" },
  { slug: "api-changes", title: "API changes", group: "The migration" },
  { slug: "the-dashboard", title: "The dashboard", group: "Use it" },
  { slug: "the-migrations-api", title: "The migrations API", group: "Use it" },
  { slug: "run-it-locally", title: "Run it locally", group: "Use it" },
  { slug: "limitations", title: "Limitations", group: "Use it" },
];

export function docSection(slug: string): DocSection | undefined {
  return DOC_SECTIONS.find((section) => section.slug === slug);
}
