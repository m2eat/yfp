import { z } from 'zod';

/** Built-in scheduled jobs an organization can switch off or move; others are shown but not configurable. */
export const configurableScheduledJobKeys = ['daily-digest'] as const;
export type ConfigurableScheduledJobKey = (typeof configurableScheduledJobKeys)[number];

/** Morning digest: on or off, and the local hour its two-hour sending window starts. */
export const scheduledJobSettingsInputSchema = z.object({
  version: z.number().int().nonnegative(),
  enabled: z.boolean(),
  hour: z.number().int().min(6).max(11),
}).strict();
export type ScheduledJobSettingsInput = z.infer<typeof scheduledJobSettingsInputSchema>;

/**
 * - `ok`: woke on time and the last wake succeeded;
 * - `failing`: the last wake failed;
 * - `stale`: has not woken for several of its periods (the worker may be down);
 * - `never`: has not woken since this deployment started recording;
 * - `off`: switched off for this organization.
 */
export type ScheduledJobHealth = 'ok' | 'failing' | 'stale' | 'never' | 'off';

export type ScheduledJobView = {
  key: string;
  name: string;
  description: string;
  group: 'business' | 'system';
  /** How often it runs, in words. */
  cadence: string;
  health: ScheduledJobHealth;
  lastRunAt: string | null;
  lastSucceededAt: string | null;
  /** The last wake's one-line summary, or its error when it failed. */
  lastDetail: string | null;
  consecutiveFailures: number;
  nextRunAt: string | null;
  /** This organization's jobs of this kind that failed in the last 24 hours. */
  failedJobs24h: number;
  /** What it means for this organization right now, e.g. how many projects it scans. */
  summary: string;
  /** Where its own settings live, when they are not on this page. */
  configureAt: { label: string; href: string } | null;
  settings: { version: number; enabled: boolean; hour: number } | null;
};
