/** Display metadata; only the opaque ID may be used to request opening a recent file. */
export interface RecentFile {
  id: string;
  path: string;
  name: string;
  lastOpened: number;
  encoding?: string;
}

export const recentFileLimit = 50;
