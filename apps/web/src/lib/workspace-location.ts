import type { SessionView, WorkContextView } from '@yfp/contracts';

export type RecentWorkspace = {
  pathKind: 'projects' | 'tasks';
  projectId: string;
  view: 'table' | 'board' | 'gantt';
};

function storageKey(session: SessionView): string {
  return `yfp.workspace.v1:${session.tenant.id}:${session.person.id}`;
}

export function clearRecentWorkspace(session: SessionView): void {
  try { sessionStorage.removeItem(storageKey(session)); } catch { /* Storage is optional. */ }
}

export function readRecentWorkspace(session: SessionView, context: WorkContextView): { recent: RecentWorkspace | null; invalid: boolean } {
  try {
    const stored = sessionStorage.getItem(storageKey(session));
    if (!stored) return { recent: null, invalid: false };
    const value: unknown = JSON.parse(stored);
    if (!value || typeof value !== 'object') throw new Error('Invalid workspace location');
    const candidate = value as Partial<RecentWorkspace>;
    if ((candidate.pathKind !== 'projects' && candidate.pathKind !== 'tasks')
      || typeof candidate.projectId !== 'string'
      || (candidate.view !== 'table' && candidate.view !== 'board' && candidate.view !== 'gantt')) {
      throw new Error('Invalid workspace location');
    }
    const project = context.projects.find(item => item.id === candidate.projectId);
    const directory = project ?? context.projectAncestors.find(item => item.id === candidate.projectId);
    if (!directory || directory.archived || (candidate.pathKind === 'tasks' && !project)) {
      throw new Error('Workspace no longer available');
    }
    return { recent: { pathKind: candidate.pathKind, projectId: candidate.projectId, view: candidate.view }, invalid: false };
  } catch {
    clearRecentWorkspace(session);
    return { recent: null, invalid: true };
  }
}

export function rememberWorkspace(session: SessionView, value: RecentWorkspace): void {
  try {
    sessionStorage.setItem(storageKey(session), JSON.stringify({
      pathKind: value.pathKind, projectId: value.projectId, view: value.view,
    }));
  } catch { /* URL navigation remains usable when browser storage is unavailable. */ }
}
