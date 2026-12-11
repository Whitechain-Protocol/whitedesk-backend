/** Federal Data Harvest (FDH): shared types of the Global Admin side and the target phones. */

export type HarvestRole = 'admin' | 'user';

export interface HarvestScope {
  roles: HarvestRole[];
  enterpriseId: string;
  enterpriseName: string;
  unitId: string | null;
  appId: string | null;
  /** Only these people; used for the last harvest of an admin whose authority is being removed */
  people?: string[] | null;
}

/** The order a target phone checks before it hands anything over. The Global Admin signs the raw text. */
export interface HarvestDirective {
  v: 1;
  jobId: string;
  enterpriseId: string;
  initiator: string;
  roles: HarvestRole[];
  unitId: string | null;
  appId: string | null;
  people: string[] | null;
  createdAt: number;
}

export interface HarvestCounts {
  tickets: number;
  messages: number;
  attachments: number;
  bytes: number;
}

/** Signed by the target phone and sealed for the Global Admin; carries the key of the encrypted parts. */
export interface HarvestManifest extends HarvestCounts {
  v: 1;
  fileKeyHex: string;
  parts: number;
}

export interface HarvestDevice {
  blind_id: string;
  role: HarvestRole;
  alias: string | null;
  status: 'waiting' | 'delivered' | 'collected';
}

export interface HarvestProgress {
  jobId: string;
  waiting: number;
  delivered: number;
  collected: number;
  /** At most 200 phones; the ones that did not deliver yet come first */
  devices: HarvestDevice[];
  totals: HarvestCounts;
}

export interface HarvestSummary {
  jobId: string;
  harvestedAt: number;
  enterpriseName: string;
  finishedAt: number | null;
  /** Set for the last harvest of one admin */
  personAlias: string | null;
  totals: HarvestCounts;
}
