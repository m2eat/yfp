import { useQuery } from "@tanstack/react-query";
import type { HandlerScope } from "@yfp/contracts";
import type { MarkdownViewSource } from "@/components/markdown-view";
import { type ProjectMemberDuty, type WorkPerson, workApi } from "@/lib/work-api";

/** Project modules for the module field; archived ones only when already chosen. */
export function useProjectModules(projectId: string | undefined) {
  return useQuery({ queryKey: ["projectModules", projectId], queryFn: () => workApi.modules(projectId!), enabled: Boolean(projectId), staleTime: 30_000 });
}

export function useProjectLabels(projectId: string | undefined) {
  return useQuery({ queryKey: ["projectLabels", projectId], queryFn: () => workApi.labels(projectId!), enabled: Boolean(projectId), staleTime: 30_000 });
}

export function useProjectMilestones(projectId: string | undefined) {
  return useQuery({ queryKey: ["projectMilestones", projectId], queryFn: () => workApi.milestones(projectId!), enabled: Boolean(projectId), staleTime: 30_000 });
}

export function issueError(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/** A project member as the role pickers see them: whether they take work, and in which roles. */
export type RolePerson = WorkPerson & { duties?: readonly string[]; acceptingWork?: boolean };

export function toPeople(members: ProjectMemberDuty[]): RolePerson[] {
  return members.map(member => ({ id: member.id, name: member.name, jobTitle: member.jobTitle, active: member.active, duties: member.duties, acceptingWork: member.acceptingWork }));
}

/**
 * The people a role may go to: active members, in a duty-scoped project only those who may take the role; someone who
 * paused taking work only when a manager names them (marked). The current holder stays listed, marked, when they no
 * longer qualify, so an edit shows who is there instead of a bare id.
 */
export function roleOptions(people: RolePerson[], role: "reviewer" | "tester" | "acceptor" | "releaser", current: unknown, scope: HandlerScope | undefined, manager: boolean) {
  const eligible = (person: RolePerson) => person.active && (manager || person.acceptingWork !== false)
    && (scope === "open" || !person.duties || person.duties.includes(role));
  const options = people.filter(eligible).map(person => ({ value: person.id, label: person.acceptingWork === false ? `${person.name}（暂停接单）` : person.name }));
  const holder = typeof current === "string" && current ? people.find(person => person.id === current) : undefined;
  if (holder && !eligible(holder)) options.push({ value: holder.id, label: `${holder.name}（未设为可担任）` });
  return [{ value: "", label: "未指定" }, ...options];
}

export function roleHint(scope: HandlerScope | undefined, label: string): string {
  return scope === "open" ? "可选择项目的任意成员。" : `只列出设为可担任「${label}」的成员。`;
}

/**
 * The people who may help as collaborators: active project members, whatever their duties and whether they take work,
 * since collaborators own nothing. Those already on the item stay listed, marked, when they no longer qualify.
 */
export function collaboratorOptions(people: RolePerson[], current: unknown) {
  const options = people.filter(person => person.active).map(person => ({ value: person.id, label: person.name }));
  for (const id of Array.isArray(current) ? current : []) {
    if (typeof id !== "string" || options.some(option => option.value === id)) continue;
    const person = people.find(entry => entry.id === id);
    options.push({ value: id, label: `${person?.name ?? "已无法显示"}（已不是项目在职成员）` });
  }
  return options;
}

export function issueResource(id: string): MarkdownViewSource {
  return { owner: "work", type: "issue", contractVersion: 1, id };
}

