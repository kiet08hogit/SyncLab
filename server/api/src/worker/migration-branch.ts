import type { JobWithRepository } from './claim-job';

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Shared by publication reconciliation and migration execution; no eligibility checks here. */
export function migrationBranch(
  record: Pick<JobWithRepository, 'kind' | 'dependencyName' | 'targetVersion'>,
  change?: {
    id: string;
    kind: string;
    field: string | null;
    operation: string | null;
    provider: { slug: string };
  },
): string {
  if (record.kind === 'dependency')
    return `synclab/${slug(record.dependencyName ?? '')}-${slug(record.targetVersion ?? '')}`;
  if (!change) throw new Error('An API-change branch requires its change');
  const subject = slug(change.field ?? change.operation ?? change.kind)
    .slice(0, 60)
    .replace(/-+$/, '');
  return `synclab/api-${change.provider.slug}-${subject}-${change.id.slice(0, 8)}`;
}
