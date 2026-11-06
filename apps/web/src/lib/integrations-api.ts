import type {
  DirectorySyncView,
  FeishuCapabilityCatalog,
  FeishuCapabilityCheckInput,
  FeishuCapabilityReport,
  FeishuSelfMessageInput,
  FeishuSelfMessageResult,
  ManualNotificationPreviewInput,
  NotificationPreviewView,
  ProjectChatBindingInput,
  ProjectChatBindingView,
  ProjectIntegrationView,
  VisibleChatView,
} from "@yfp/contracts";

import { request } from "@/lib/api";
import { workEpochHeader } from "@/lib/work-epoch";

export const integrationApi = {
  feishuCapabilities: () => request<FeishuCapabilityCatalog>("/integrations/feishu/capabilities"),
  checkFeishuCapabilities: (csrfToken: string, input: FeishuCapabilityCheckInput) => request<FeishuCapabilityReport>("/integrations/feishu/capabilities/check", { body: input, method: "POST", csrfToken }),
  sendFeishuSelfMessage: (csrfToken: string, input: FeishuSelfMessageInput) => request<FeishuSelfMessageResult>("/integrations/feishu/capabilities/self-message", { body: input, method: "POST", csrfToken }),
  directoryStatus: () => request<DirectorySyncView>("/integrations/directory"),
  requestDirectorySync: (csrfToken: string) => request<DirectorySyncView>("/integrations/directory/sync", { method: "POST", csrfToken }),
  project: (projectId: string) => request<ProjectIntegrationView>(`/projects/${projectId}/integrations`),
  visibleChats: (projectId: string) => request<VisibleChatView[]>(`/projects/${projectId}/integrations/visible-chats`),
  requestChatSync: (projectId: string, csrfToken: string, workEpoch: number) => request<ProjectIntegrationView>(`/projects/${projectId}/integrations/visible-chats/sync`, { method: "POST", csrfToken, headers: workEpochHeader(workEpoch) }),
  bindChat: (projectId: string, csrfToken: string, input: ProjectChatBindingInput, workEpoch: number) => request<ProjectChatBindingView>(`/projects/${projectId}/integrations/bindings`, { body: input, method: "POST", csrfToken, headers: workEpochHeader(workEpoch) }),
  unbindChat: (projectId: string, bindingId: string, csrfToken: string, workEpoch: number) => request<void>(`/projects/${projectId}/integrations/bindings/${bindingId}`, { method: "DELETE", csrfToken, headers: workEpochHeader(workEpoch) }),
  previewReminder: (csrfToken: string, input: ManualNotificationPreviewInput, workEpoch: number) => request<NotificationPreviewView>("/notifications/previews", { body: input, method: "POST", csrfToken, headers: workEpochHeader(workEpoch) }),
  confirmReminder: (previewId: string, csrfToken: string, confirmationHash: string, workEpoch: number) => request<NotificationPreviewView>(`/notification-previews/${previewId}/confirm`, { body: { confirmationHash }, method: "POST", csrfToken, headers: workEpochHeader(workEpoch) }),
  markNotificationRead: (notificationId: string, csrfToken: string, workEpoch?: number) => request<void>(`/notifications/${notificationId}/read`, { method: "POST", csrfToken, headers: workEpoch === undefined ? undefined : workEpochHeader(workEpoch) }),
};
