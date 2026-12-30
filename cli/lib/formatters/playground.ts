import type { TableColumn } from '../types';
import { formatDate } from '../output';
import type { PlaygroundRow } from '../schemas';

export const playgroundColumns: TableColumn<PlaygroundRow>[] = [
  { header: 'Slug', key: 'slug', width: 26 },
  { header: 'Title', key: 'title', width: 28 },
  {
    header: 'Kind',
    key: (row) =>
      row.kind === 'static' ? `static v${row.currentVersion}` : `live (${row.healthStatus})`,
    width: 14,
  },
  {
    header: 'Review',
    key: (row) => row.latestReview?.status ?? 'none',
    width: 18,
  },
  {
    header: 'Project',
    key: (row) => row.project ?? '-',
    width: 18,
  },
  {
    header: 'Updated',
    key: (row) => formatDate(row.updatedAt),
    width: 20,
  },
];
