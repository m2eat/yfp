import type { CommandActivityView } from "@yfp/contracts";

import { request } from "@/lib/api";

export const activityApi = {
  list: (limit = 20) => request<CommandActivityView[]>(`/activities?limit=${limit}`),
  forRun: (runId: string) => request<CommandActivityView[]>(`/activities?limit=50&runId=${encodeURIComponent(runId)}`),
  confirm: (csrfToken: string, activityId: string) =>
    request<CommandActivityView>(`/activities/${activityId}/confirm`, { csrfToken, method: "POST" }),
  reject: (csrfToken: string, activityId: string) =>
    request<CommandActivityView>(`/activities/${activityId}/reject`, { csrfToken, method: "POST" }),
  undo: (csrfToken: string, activityId: string) =>
    request<CommandActivityView>(`/activities/${activityId}/undo`, { csrfToken, method: "POST" }),
};

export const activityQueryKey = ["assistant", "activities"] as const;
