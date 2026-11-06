import type {
  AmendReportInput,
  ConfirmReportInput,
  FeishuSelfMessageResult,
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

function reportsEpochHeader(reportsEpoch: number): HeadersInit {
  return { "x-yfp-reports-epoch": String(reportsEpoch) };
}

export const reportApi = {
  context: () => request<ReportContextView>("/reports/context"),
  listMine: (query: Partial<ReportListQuery> = {}) => request<ReportListView>(queryPath("/reports", query)),
  calendar: (query: ReportCalendarQuery) => request<ReportCalendarView>(queryPath("/reports/calendar", query)),
  team: (query: TeamReportQuery) => request<TeamReportView>(queryPath("/reports/team", query)),
  report: (reportId: string) => request<ReportDetailView>(`/reports/${encodeURIComponent(reportId)}`),
  prepare: (input: PrepareReportInput, csrfToken: string, reportsEpoch: number) =>
    request<ReportDetailView>("/reports/prepare", { method: "POST", csrfToken, headers: reportsEpochHeader(reportsEpoch), body: input }),
  updateDraft: (reportId: string, input: UpdateReportInput, csrfToken: string, reportsEpoch: number) =>
    request<ReportDetailView>(`/reports/${encodeURIComponent(reportId)}/draft`, { method: "PATCH", csrfToken, headers: reportsEpochHeader(reportsEpoch), body: input }),
  refreshEvidence: (reportId: string, version: number, csrfToken: string, reportsEpoch: number) =>
    request<ReportDetailView>(`/reports/${encodeURIComponent(reportId)}/refresh`, { method: "POST", csrfToken, headers: reportsEpochHeader(reportsEpoch), body: { version } }),
  confirm: (reportId: string, input: ConfirmReportInput, csrfToken: string, reportsEpoch: number) =>
    request<ReportDetailView>(`/reports/${encodeURIComponent(reportId)}/confirm`, { method: "POST", csrfToken, headers: reportsEpochHeader(reportsEpoch), body: input }),
  amend: (reportId: string, input: AmendReportInput, csrfToken: string, reportsEpoch: number) =>
    request<ReportDetailView>(`/reports/${encodeURIComponent(reportId)}/amend`, { method: "POST", csrfToken, headers: reportsEpochHeader(reportsEpoch), body: input }),
  discard: (reportId: string, version: number, csrfToken: string, reportsEpoch: number) =>
    request<{ deleted: boolean }>(`/reports/${encodeURIComponent(reportId)}/discard`, { method: "POST", csrfToken, headers: reportsEpochHeader(reportsEpoch), body: { version } }),
  withdraw: (reportId: string, input: AmendReportInput, csrfToken: string, reportsEpoch: number) =>
    request<ReportDetailView>(`/reports/${encodeURIComponent(reportId)}/withdraw`, { method: "POST", csrfToken, headers: reportsEpochHeader(reportsEpoch), body: input }),
  settings: (teamId: string) => request<ReportSettingsView>(`/reports/settings/${encodeURIComponent(teamId)}`),
  saveSettings: (teamId: string, input: ReportSettingsInput, csrfToken: string, reportsEpoch: number) =>
    request<ReportSettingsView>(`/reports/settings/${encodeURIComponent(teamId)}`, { method: "PUT", csrfToken, headers: reportsEpochHeader(reportsEpoch), body: input }),
  testFeishu: (teamId: string, csrfToken: string, reportsEpoch: number) =>
    request<FeishuSelfMessageResult>(`/reports/settings/${encodeURIComponent(teamId)}/test-feishu`, { method: "POST", csrfToken, headers: reportsEpochHeader(reportsEpoch), body: { confirmed: true } }),
  deliveries: (teamId: string) => request<ReportDeliveryView[]>(`/reports/settings/${encodeURIComponent(teamId)}/deliveries`),
  nudge: (teamId: string, input: ReportNudgeInput, csrfToken: string, reportsEpoch: number) =>
    request<ReportNudgeResult>(`/reports/team/${encodeURIComponent(teamId)}/nudge`, { method: "POST", csrfToken, headers: reportsEpochHeader(reportsEpoch), body: input }),
};
