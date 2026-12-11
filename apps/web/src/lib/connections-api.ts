import type {
  AccessTokenCreateInput,
  AccessTokenCreatedView,
  AccessTokenView,
  CommandActivityView,
  OAuthAuthorizeDecision,
  OAuthAuthorizePreview,
  OAuthAuthorizeRequest,
  OAuthAuthorizeResult,
} from "@yfp/contracts";

import { request } from "@/lib/api";

/** External Agents (F1.5): access tokens, the OAuth consent page, and the confirmation page MCP links to. */
export const connectionsApi = {
  tokens: () => request<AccessTokenView[]>("/connections/tokens"),
  createToken: (csrfToken: string, input: AccessTokenCreateInput) =>
    request<AccessTokenCreatedView>("/connections/tokens", { method: "POST", csrfToken, body: input }),
  revokeToken: (csrfToken: string, tokenId: string) =>
    request<AccessTokenView>(`/connections/tokens/${encodeURIComponent(tokenId)}/revoke`, { method: "POST", csrfToken }),
  authorizePreview: (query: URLSearchParams) => request<OAuthAuthorizePreview>(`/oauth/authorize/preview?${query.toString()}`),
  authorize: (csrfToken: string, decision: OAuthAuthorizeDecision) =>
    request<OAuthAuthorizeResult>("/oauth/authorize", { method: "POST", csrfToken, body: decision }),
  activity: (activityId: string) => request<CommandActivityView>(`/activities/${encodeURIComponent(activityId)}`),
};

export const connectionsQueryKey = ["connections", "tokens"] as const;

/** The MCP endpoint external clients connect to: this site's origin, outside the API prefix. */
export function mcpEndpoint(): string {
  return `${window.location.origin}/mcp`;
}

export type { OAuthAuthorizeRequest };
