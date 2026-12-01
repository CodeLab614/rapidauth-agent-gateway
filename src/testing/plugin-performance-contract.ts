// Period choices copied from the plugin's public performance contract.
export type PluginPerformanceRange = 'today' | '7d' | '30d' | '90d';

// Aggregated period totals copied from the plugin's public performance contract.
export interface PluginPerformanceTotals {
  turns: number;
  waitTimeP95Ms: number | null;
  totalTimeP95Ms: number | null;
  unansweredTurns: number;
  writeAttempts: number;
  writeFailures: number;
  feedbackCount: number;
  dislikeCount: number;
  dictationSessions: number;
  dictationPartialP95Ms: number | null;
  inputTokens: number;
  cachedInputTokens: number | null;
  totalCost: number;
  modelShare: number;
  avgRounds: number;
}

// Daily series row copied from the plugin's public performance contract.
export interface PluginPerformanceDay {
  day: string;
  waitTimeP95Ms: number | null;
  totalTimeP95Ms: number | null;
  unansweredTurns: number;
  turns: number;
  totalCost: number;
  cachedInputTokens: number | null;
  inputTokens: number;
  dislikeCount: number;
  feedbackCount: number;
  dictationPartialP95Ms: number | null;
}

// Review row copied from the plugin's public performance contract.
export interface PluginReviewTurn {
  turnId: string;
  sessionId: string;
  userId: string;
  startedAt: string;
  reason: 'slow' | 'error' | 'dislike' | 'many_rounds';
  totalMs?: number;
  rounds?: number;
  comment?: string;
}

// Successful gateway response copied from the plugin's public performance contract.
export interface PluginPerformanceResponse {
  ok: true;
  available: true;
  range: PluginPerformanceRange;
  from: string;
  to: string;
  current: PluginPerformanceTotals;
  previous: PluginPerformanceTotals;
  daily: PluginPerformanceDay[];
  failingActions: Array<{ actionName: string; failures: number; attempts: number }>;
  errorReasons: Array<{ errorCode: string; count: number }>;
  reviewTurns: PluginReviewTurn[];
  recentDislikeComments: Array<{ userId: string; comment: string; at: string }>;
  allEnvironments: boolean;
}
