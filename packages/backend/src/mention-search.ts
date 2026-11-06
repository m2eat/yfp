import {
  assistantMentionSearchSchema,
  type Actor,
  type AssistantMentionView,
  type ProjectView,
} from '@yfp/contracts';
import type { OrganizationDirectoryService } from './org-directory.js';
import type { WorkService } from './work.js';

const PER_GROUP = 6;
/** Personal scope spans the person's projects; cap the fan-out for repositories. */
const MAX_PROJECTS = 12;

type MentionSource = (actor: Actor, query: string, projects: ProjectView[], projectId: string | null) => Promise<AssistantMentionView[]>;

function matches(text: string, query: string): boolean {
  return text.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
}

/**
 * `@` candidates for the Agent composer. Each source answers through its owner's own access checks;
 * further sources (Feishu documents, attachments, MCP resources) are added to `sources`.
 */
export class MentionSearchService {
  private readonly sources: MentionSource[];

  constructor(private readonly work: WorkService, private readonly directory: OrganizationDirectoryService) {
    this.sources = [this.people, this.projects, this.issues, this.repositories];
  }

  async search(actor: Actor, input: unknown): Promise<AssistantMentionView[]> {
    const parsed = assistantMentionSearchSchema.parse(input);
    const projectId = parsed.scope.owner === 'work' && parsed.scope.type === 'project' && typeof parsed.scope.data.projectId === 'string'
      ? parsed.scope.data.projectId
      : null;
    const projects = (await this.work.listProjects(actor)).filter(project => !project.archived);
    const results = await Promise.all(this.sources.map(source => source(actor, parsed.query, projects, projectId).catch(() => [])));
    return results.flatMap(items => items.slice(0, PER_GROUP));
  }

  private nearbyProjects(projects: ProjectView[], projectId: string | null): ProjectView[] {
    return projectId ? projects.filter(project => project.id === projectId) : projects.slice(0, MAX_PROJECTS);
  }

  /** Colleagues the person may see (reporting line and project co-members), labelled with position and department. */
  private people: MentionSource = async (actor, query) => (await this.directory.listPeople(actor, { query: query || undefined, limit: PER_GROUP }))
    .map(person => ({
      id: person.id, type: 'identity.person', label: person.name,
      detail: [person.positionName ?? (person.jobTitle || null), person.departmentName].filter(Boolean).join(' · ') || null,
      group: 'people',
    }));

  private projects: MentionSource = async (_actor, query, projects) => projects
    .filter(project => matches(project.name, query))
    .map(project => ({ id: project.id, type: 'work.project', label: project.name, detail: null, group: 'projects' }));

  private issues: MentionSource = async (actor, query, projects, projectId) => {
    const projectName = new Map(projects.map(project => [project.id, project.name]));
    const items = projectId
      ? (await this.work.queryIssues(actor, projectId, { search: query || undefined, pageSize: PER_GROUP })).items
      : (await this.work.queryPersonalWork(actor, { search: query || undefined, pageSize: PER_GROUP })).items;
    return items.map(item => ({
      id: item.id, type: 'work.issue', label: item.title,
      detail: [item.key, projectId ? item.assignee?.name : projectName.get(item.projectId)].filter(Boolean).join(' · ') || null, group: 'issues',
    }));
  };

  private repositories: MentionSource = async (actor, query, projects, projectId) => {
    const found: AssistantMentionView[] = [];
    for (const project of this.nearbyProjects(projects, projectId)) {
      const { connections, providers } = await this.work.listCodeConnections(actor, project.id);
      for (const connection of connections) {
        if (!connection.enabled || !(matches(connection.repository, query) || matches(connection.name, query))) continue;
        const provider = providers.find(candidate => candidate.id === connection.provider)?.name ?? connection.provider;
        found.push({
          id: connection.id, type: 'code.repository', label: connection.repository,
          detail: `${provider} · ${project.name}`, group: 'repositories',
        });
      }
      if (found.length >= PER_GROUP) break;
    }
    return found;
  };
}
