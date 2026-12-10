import type { ChangeSetUndoResult, ChangeSetView, CommandActivityView } from "@yfp/contracts";

import { request } from "@/lib/api";

export const activityApi = {
  list: (limit = 20) => request<CommandActivityView[]>(`/activities?limit=${limit}`),
  confirm: (csrfToken: string, activityId: string) =>
    request<CommandActivityView>(`/activities/${activityId}/confirm`, { csrfToken, method: "POST" }),
  reject: (csrfToken: string, activityId: string) =>
    request<CommandActivityView>(`/activities/${activityId}/reject`, { csrfToken, method: "POST" }),
  undo: (csrfToken: string, activityId: string) =>
    request<CommandActivityView>(`/activities/${activityId}/undo`, { csrfToken, method: "POST" }),
  /** An Agent run's change set has the run's id. */
  changeSet: (changeSetId: string) => request<ChangeSetView>(`/change-sets/${encodeURIComponent(changeSetId)}`),
  undoChangeSet: (csrfToken: string, changeSetId: string) =>
    request<ChangeSetUndoResult>(`/change-sets/${encodeURIComponent(changeSetId)}/undo`, { csrfToken, method: "POST" }),
};

export const activityQueryKey = ["assistant", "activities"] as const;
