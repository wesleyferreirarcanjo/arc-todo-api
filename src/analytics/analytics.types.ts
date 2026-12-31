import type { GoalStage } from '../goals/goal-stage.util';
import { TaskStatus } from '../tasks/task.enums';
import {
  ANALYTICS_COMPLETION_TIMESTAMP_SOURCE,
  ANALYTICS_TEST_DURATION_SOURCE,
} from './analytics-summary.util';
import type { GrowthMetric } from './analytics-period.util';
import type { AnalyticsPeriodKey } from './analytics-period.util';

export type AnalyticsByStatus = Record<TaskStatus, number>;

export interface AnalyticsPersonRow {
  userId: string | null;
  username: string;
  tasksCreated: number;
  tasksCompleted: number;
  moves: number;
  openBugs: number;
  averageMsToDone: number | null;
  sampleSizeToDone: number;
  averageMsInTest: number | null;
  sampleSizeTestDwells: number;
}

export interface AnalyticsLastInteractionRow {
  userId: string;
  username: string;
  lastInteractedAt: string | null;
  action: string | null;
  summary: string | null;
  tasksLast24h: number;
  checklistLast24h: number;
  bugsLast24h: number;
  tasksLast7d: number;
  checklistLast7d: number;
  bugsLast7d: number;
}

export interface AnalyticsPeriodInfo {
  key: AnalyticsPeriodKey;
  label: string;
  from: string | null;
  to: string | null;
  previousLabel: string | null;
  compareFrom: string | null;
  compareTo: string | null;
}

export interface AnalyticsDwellStat {
  averageMs: number | null;
  sampleSize: number;
}

export type AnalyticsDwellByStatus = Record<TaskStatus, AnalyticsDwellStat>;

export interface AnalyticsLongestStay {
  status: TaskStatus;
  label: string;
  averageMs: number;
  sampleSize: number;
}

/** Stage times come from status changes, which cannot tell Backlog, Discuss and Ready apart. */
export type AnalyticsDwellStage = 'notStarted' | 'running' | 'done';

/** The projects in scope that are on goals. */
export interface AnalyticsGoals {
  /** The scope also holds projects on the old board: `byStatus` and `dwellByStatus` count only those. */
  oldBoard: boolean;
  /** Goals on the wall now: top-level and not archived. */
  byStage: Record<GoalStage, number>;
  needsYou: number;
  dwell: Record<AnalyticsDwellStage, AnalyticsDwellStat>;
  longestStay: (AnalyticsDwellStat & { label: string; averageMs: number }) | null;
}

export type AnalyticsTrendGranularity = 'day' | 'week';

export interface AnalyticsTrendBucket {
  date: string;
  tasksCreated: number;
  tasksCompleted: number;
  moves: number;
  bugReports: number;
}

export interface AnalyticsTrend {
  granularity: AnalyticsTrendGranularity;
  buckets: AnalyticsTrendBucket[];
}

export interface AnalyticsSummary {
  period: AnalyticsPeriodInfo;
  growth: {
    tasksCreated: GrowthMetric;
    tasksCompleted: GrowthMetric;
    moves: GrowthMetric;
    bugReports: GrowthMetric;
  };
  tasksCreated: number;
  tasksCompleted: number;
  activeCount: number;
  archivedCount: number;
  byStatus: AnalyticsByStatus;
  openBugs: number;
  bugReports: number;
  moves: number;
  averageMsToDone: number | null;
  sampleSize: number;
  completionTimestampSource: typeof ANALYTICS_COMPLETION_TIMESTAMP_SOURCE;
  averageMsToSolveBug: number | null;
  sampleSizeBugSolves: number;
  averageMsInDevTest: number | null;
  sampleSizeDevTestDwells: number;
  averageMsInQaTest: number | null;
  sampleSizeQaTestDwells: number;
  testDurationSource: typeof ANALYTICS_TEST_DURATION_SOURCE;
  dwellByStatus: AnalyticsDwellByStatus;
  longestStay: AnalyticsLongestStay | null;
  /** Absent when no project in scope is on goals. */
  goals?: AnalyticsGoals;
  checklistTasks: number;
  checklistItemsTotal: number;
  checklistItemsChecked: number;
  checklistCompleteTasks: number;
  checklistOpenBugs: number;
  byPerson: AnalyticsPersonRow[];
  lastInteractions: AnalyticsLastInteractionRow[];
  trend: AnalyticsTrend;
}

export interface AnalyticsBugFlagDossier {
  id: string;
  taskId: string;
  displayId: string;
  title: string;
  primary: string;
  secondary: string[];
  motivo: string;
  evidence: string | null;
  taskScore: number | null;
  flagScore: number | null;
  createdAt: string;
  createdById: string | null;
}
