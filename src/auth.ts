import Database from "better-sqlite3";

export interface ProjectRegistration {
  project_id: string;
  name: string;
  owner: string;
}

interface ProjectRow {
  project_id: string;
  name: string;
  owner: string;
  created_at: string;
  active: number;
}

export class ProjectAuth {
  private db: Database.Database;

  constructor(db: Database.Database) {
    this.db = db;
  }

  registerProject(reg: ProjectRegistration): void {
    const now = new Date().toISOString();
    this.db.prepare(
      "INSERT INTO projects (project_id, name, owner, created_at) VALUES (?, ?, ?, ?)"
    ).run(reg.project_id, reg.name, reg.owner, now);
  }

  isAuthorized(projectId: string): boolean {
    const row = this.db.prepare<[string], ProjectRow>(
      "SELECT * FROM projects WHERE project_id = ? AND active = 1"
    ).get(projectId);
    return row !== undefined;
  }

  validateTaskProject(requestedProject: string, taskProject: string): boolean {
    return requestedProject === taskProject;
  }

  listProjects(): ProjectRow[] {
    return this.db.prepare<[], ProjectRow>(
      "SELECT * FROM projects WHERE active = 1"
    ).all();
  }

  getProject(projectId: string): ProjectRow | undefined {
    return this.db.prepare<[string], ProjectRow>(
      "SELECT * FROM projects WHERE project_id = ?"
    ).get(projectId);
  }
}
