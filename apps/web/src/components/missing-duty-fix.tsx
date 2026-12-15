import { useState } from "react";
import { Button, Toast } from "@douyinfe/semi-ui";
import { useQueryClient } from "@tanstack/react-query";
import { dutyLabels, duties, type Duty } from "@yfp/contracts";
import { useWorkspace } from "@/components/workspace";
import { ApiClientError } from "@/lib/api";
import { workApi } from "@/lib/work-api";

type Refusal = { role?: string; personId?: string; reason?: string };

/** The duties a refused appointment lacked, per person: only refusals because the project limits roles to duties. */
export function missingDuties(error: unknown): Map<string, Duty[]> {
  const missing = new Map<string, Duty[]>();
  if (!(error instanceof ApiClientError) || error.code !== "ASSIGNEE_NOT_ELIGIBLE") return missing;
  const refused = Array.isArray(error.details?.refused) ? error.details.refused as Refusal[] : [];
  for (const entry of refused) {
    if (entry.reason !== "duty_not_held" || !entry.personId || !duties.includes(entry.role as Duty)) continue;
    missing.set(entry.personId, [...missing.get(entry.personId) ?? [], entry.role as Duty]);
  }
  return missing;
}

/**
 * For a project manager whose appointment was refused because someone may not take the role yet: one button that lets
 * them take it, then retries what was refused.
 */
export function MissingDutyFix({ error, projectId, manager, onFixed }: { error: unknown; projectId: string; manager: boolean; onFixed: () => void }) {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const missing = missingDuties(error);
  if (!manager || missing.size === 0) return null;
  const roles = [...new Set([...missing.values()].flat())].map(duty => `「${dutyLabels[duty]}」`).join("、");
  const fix = async () => {
    setPending(true);
    try {
      for (const [personId, add] of missing) await workApi.addMemberDuties(projectId, { personId, duties: add }, session.csrfToken);
      await Promise.all(["project-members", "project-member-duties", "projectMembers"].map(key => queryClient.invalidateQueries({ queryKey: [key, projectId] })));
      Toast.success(`已设为可担任${roles}`);
      onFixed();
    } catch (reason) {
      Toast.error(reason instanceof Error ? reason.message : "设置失败");
    } finally {
      setPending(false);
    }
  };
  return <Button loading={pending} onClick={() => void fix()} size="small" theme="solid">设为可担任{roles}并重试</Button>;
}
