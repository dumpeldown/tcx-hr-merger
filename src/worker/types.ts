export interface HrSample {
  timestampMs: number;
  bpm: number;
}

export interface MergeOptions {
  overwriteExistingHr: boolean;
  updateLapSummaries: boolean;
}

export interface PlausibilityWarning {
  level: 'warning' | 'info';
  code: string;
  message: string;
}

export interface MergeStats {
  sport: string;
  activityId: string;
  totalTrackpoints: number;
  matchedAnchorCount: number;
  interpolatedCount: number;
  totalWatchSamplesInJson: number;
  minHr: number;
  avgHr: number;
  maxHr: number;
  lapCount: number;
  durationSeconds: number;
  hasGpsData: boolean;
  interpolationMethod: 'cubic-spline' | 'linear-fallback' | 'constant-fallback';
  clampedPointsCount: number;
}

export interface ChartPoint {
  timeMs: number;
  bpm: number;
  isAnchor: boolean;
  distanceMeters: number | null;
  altitudeMeters: number | null;
}

export interface MergeResult {
  tcxXml: string;
  gpxXml: string | null;
  stats: MergeStats;
  warnings: PlausibilityWarning[];
  chartPoints: ChartPoint[];
}

export interface MergeWorkerRequest {
  type: 'MERGE_REQUEST';
  tcxContent: string;
  hrJsonContent: string;
  options: MergeOptions;
}

export type MergeWorkerResponse =
  | {
      type: 'MERGE_SUCCESS';
      result: MergeResult;
    }
  | {
      type: 'MERGE_ERROR';
      error: string;
    };
