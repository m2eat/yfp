import type {
  ExternalOperationControlView,
  ExternalOperationReconcileResult,
  ModuleControlCommand,
  ModuleControlView,
  ModuleJobControlView,
  ModuleOperationView,
} from "@yfp/contracts";

import { request } from "@/lib/api";

type ProvisionModuleControlInput = Extract<ModuleControlCommand, { kind: "provision" }>;

export const moduleControlApi = {
  overview: () => request<ModuleControlView>("/modules"),
  jobs: () => request<ModuleJobControlView>("/modules/jobs"),
  externalOperations: () => request<ExternalOperationControlView>("/modules/external-operations"),
  reconcileExternalOperation: (csrfToken: string, operationId: string) =>
    request<ExternalOperationReconcileResult>(`/modules/external-operations/${operationId}/reconcile`, { csrfToken, method: "POST" }),
  provision: (csrfToken: string, input: ProvisionModuleControlInput) =>
    request<ModuleOperationView>("/modules/operations", { body: input, csrfToken, method: "POST" }),
  command: (csrfToken: string, input: ModuleControlCommand) =>
    request<ModuleOperationView>("/modules/operations", { body: input, csrfToken, method: "POST" }),
};
