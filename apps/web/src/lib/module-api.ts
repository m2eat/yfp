import type {
  ExternalOperationControlView,
  ExternalOperationReconcileResult,
  ModuleJobControlView,
} from "@yfp/contracts";

import { request } from "@/lib/api";

export const moduleControlApi = {
  jobs: () => request<ModuleJobControlView>("/modules/jobs"),
  externalOperations: () => request<ExternalOperationControlView>("/modules/external-operations"),
  reconcileExternalOperation: (csrfToken: string, operationId: string) =>
    request<ExternalOperationReconcileResult>(`/modules/external-operations/${operationId}/reconcile`, { csrfToken, method: "POST" }),
};
