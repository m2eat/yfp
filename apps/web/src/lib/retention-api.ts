import type {
  PurgeApprovalInput, PurgeExecutionInput, PurgePlanInput, RetentionOverview, RetentionPolicyCommand,
} from "@yfp/contracts";
import { request } from "@/lib/api";

export const retentionApi = {
  overview: () => request<RetentionOverview>("/modules/retention"),
  policy: (csrfToken: string, body: RetentionPolicyCommand) => request<unknown>("/modules/retention/policy", { method: "POST", csrfToken, body }),
  plan: (csrfToken: string, body: PurgePlanInput) => request<unknown>("/modules/retention/purge/plans", { method: "POST", csrfToken, body }),
  approve: (csrfToken: string, body: PurgeApprovalInput) => request<unknown>("/modules/retention/purge/approve", { method: "POST", csrfToken, body }),
  execute: (csrfToken: string, body: PurgeExecutionInput) => request<unknown>("/modules/retention/purge/execute", { method: "POST", csrfToken, body }),
};
