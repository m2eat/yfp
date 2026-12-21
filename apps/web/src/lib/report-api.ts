import type {
  AmendReportInput,
  ConfirmReportInput,
  FeishuSelfMessageResult,
  MoveReportInput,
  PrepareReportInput,
  ReportCalendarQuery,
  ReportCalendarView,
  ReportContextView,
  ReportDeliveryView,
  ReportDetailView,
  ReportListQuery,
  ReportListView,
  ReportNudgeInput,
  ReportNudgeResult,
  ReportSettingsInput,
  ReportSettingsView,
  TeamReportQuery,
  TeamReportView,
  UpdateReportInput,
} from "@yfp/contracts";

import { request } from "@/lib/api";

function queryString(query: Record<string, string | number | boolean | undefined>): string {
  const parameters = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) parameters.set(key, String(value));
  }
  return parameters.toString();
}

function queryPath(path: string, query: Record<string, string | number | boolean | undefined>): string {
  const search = queryString(query);
  return search ? `${path}?${search}` : path;
}

export const reportApi = {
  context: () => request<ReportContextView>("/reports/context"),
  listMine: (query: Partial<ReportListQuery> = {}) => request<ReportListView>(queryPath("/reports", query)),
  calendar: (query: ReportCalendarQuery) => request<ReportCalendarView>(queryPath("/reports/calendar", query)),
  team: (query: TeamReportQuery) => request<TeamReportView>(queryPath("/reports/team", query)),
  report: (reportId: string) => request<ReportDetailView>(`/reports/${encodeURIComponent(reportId)}`),
  prepare: (input: PrepareReportInput, csrfToken: string) =>
    request<ReportDetailView>("/reports/prepare", { method: "POST", csrfToken, body: input }),
  updateDraft: (reportId: string, input: UpdateReportInput, csrfToken: string) =>
    request<ReportDetailView>(`/reports/${encodeURIComponent(reportId)}/draft`, { method: "PATCH", csrfToken, body: input }),
  refreshEvidence: (reportId: string, version: number, csrfToken: string) =>
    request<ReportDetailView>(`/reports/${encodeURIComponent(reportId)}/refresh`, { method: "POST", csrfToken, body: { version } }),
  confirm: (reportId: string, input: ConfirmReportInput, csrfToken: string) =>
    request<ReportDetailView>(`/reports/${encodeURIComponent(reportId)}/confirm`, { method: "POST", csrfToken, body: input }),
  amend: (reportId: string, input: AmendReportInput, csrfToken: string) =>
    request<ReportDetailView>(`/reports/${encodeURIComponent(reportId)}/amend`, { method: "POST", csrfToken, body: input }),
  discard: (reportId: string, version: number, csrfToken: string) =>
    request<{ deleted: boolean }>(`/reports/${encodeURIComponent(reportId)}/discard`, { method: "POST", csrfToken, body: { version } }),
  move: (reportId: string, input: MoveReportInput, csrfToken: string) =>
    request<ReportDetailView>(`/reports/${encodeURIComponent(reportId)}/move`, { method: "POST", csrfToken, body: input }),
  withdraw: (reportId: string, input: AmendReportInput, csrfToken: string) =>
    request<ReportDetailView>(`/reports/${encodeURIComponent(reportId)}/withdraw`, { method: "POST", csrfToken, body: input }),
  settings: (teamId: string) => request<ReportSettingsView>(`/reports/settings/${encodeURIComponent(teamId)}`),
  saveSettings: (teamId: string, input: ReportSettingsInput, csrfToken: string) =>
    request<ReportSettingsView>(`/reports/settings/${encodeURIComponent(teamId)}`, { method: "PUT", csrfToken, body: input }),
  testFeishu: (teamId: string, csrfToken: string) =>
    request<FeishuSelfMessageResult>(`/reports/settings/${encodeURIComponent(teamId)}/test-feishu`, { method: "POST", csrfToken, body: { confirmed: true } }),
  deliveries: (teamId: string) => request<ReportDeliveryView[]>(`/reports/settings/${encodeURIComponent(teamId)}/deliveries`),
  nudge: (teamId: string, input: ReportNudgeInput, csrfToken: string) =>
    request<ReportNudgeResult>(`/reports/team/${encodeURIComponent(teamId)}/nudge`, { method: "POST", csrfToken, body: input }),
};
