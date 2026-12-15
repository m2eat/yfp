import type { Duty, HandlerScope } from "@yfp/contracts";

/** The parts of a project member a role picker looks at. */
export type RoleMember = { id: string; name: string; active: boolean; duties: readonly Duty[]; acceptingWork: boolean };

/**
 * Who a picker offers for a role, mirroring the server's rules:
 * - an open project offers every active member; a duty-scoped one only those who may take the role;
 * - someone who paused taking work is offered only to a project manager naming people (or when saving a rule),
 *   and is marked so the choice is made knowingly.
 */
export function roleOptions(members: readonly RoleMember[] | undefined, role: Duty | null | undefined, scope: HandlerScope | undefined, options: {
  manager: boolean; purpose?: "appoint" | "rule";
}): Array<{ value: string; label: string }> {
  if (!role) return [];
  const purpose = options.purpose ?? "appoint";
  return (members ?? []).flatMap(member => {
    if (!member.active) return [];
    if (scope !== "open" && !member.duties.includes(role)) return [];
    if (!member.acceptingWork && purpose === "appoint" && !options.manager) return [];
    return [{ value: member.id, label: member.acceptingWork ? member.name : `${member.name}（暂停接单）` }];
  });
}

/** The hint under a role picker: who it offers, in words. */
export function roleOptionsHint(roleLabel: string, scope: HandlerScope | undefined, manager: boolean): string {
  const who = scope === "open" ? "可选择项目的任意成员" : `只能选择设为可担任「${roleLabel}」的成员`;
  return manager ? `${who}；暂停接单的成员会标出。` : `${who}，暂停接单的成员除外。`;
}
