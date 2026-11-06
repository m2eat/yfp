import type { DeploymentOverviewView, DeploymentReleaseEnrollInput, DeploymentReleaseRetireInput, DeploymentReleaseView } from "@yfp/contracts";
import { request } from "@/lib/api";

export const deploymentApi = {
  overview: () => request<DeploymentOverviewView>("/modules/deployment"),
  enroll: (csrfToken: string, body: DeploymentReleaseEnrollInput) => request<DeploymentReleaseView>("/modules/deployment/releases", { method: "POST", csrfToken, body }),
  retire: (csrfToken: string, body: DeploymentReleaseRetireInput) => request<DeploymentReleaseView>("/modules/deployment/removals", { method: "POST", csrfToken, body }),
  review: (csrfToken: string, releaseId: string) => request<DeploymentReleaseView>(`/modules/deployment/releases/${encodeURIComponent(releaseId)}/review`, { method: "POST", csrfToken }),
  execute: (csrfToken: string, releaseId: string) => request<DeploymentReleaseView>(`/modules/deployment/releases/${encodeURIComponent(releaseId)}/execute`, { method: "POST", csrfToken }),
};
