import type { Database } from "bun:sqlite";

export type ProjectSummary = {
  project: string;
  observations: number;
  prompts: number;
  sessions: number;
  tasks: number;
  lastObservation: string | null;
  legacy: boolean;
};

type CountRow = { project: string; n: number; last: string | null };

function hasTable(db: Database, table: string): boolean {
  return Boolean(
    db
      .query<{ name: string }, [string]>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
      )
      .get(table),
  );
}

function counts(db: Database, table: "prompts" | "sessions" | "tasks"): Map<string, number> {
  if (!hasTable(db, table)) return new Map();
  const rows = db
    .query<CountRow, []>(`SELECT project, count(*) AS n, NULL AS last FROM ${table} GROUP BY project`)
    .all();
  return new Map(rows.map((row) => [row.project, row.n]));
}

export function listProjects(db: Database): ProjectSummary[] {
  const observationRows = hasTable(db, "observations")
    ? db
        .query<CountRow, []>(
          `SELECT project, count(*) AS n, max(created_at) AS last
           FROM observations GROUP BY project`,
        )
        .all()
    : [];
  const observations = new Map(observationRows.map((row) => [row.project, row]));
  const prompts = counts(db, "prompts");
  const sessions = counts(db, "sessions");
  const tasks = counts(db, "tasks");
  const names = new Set([
    ...observations.keys(),
    ...prompts.keys(),
    ...sessions.keys(),
    ...tasks.keys(),
  ]);

  return [...names]
    .map((project) => {
      const observation = observations.get(project);
      return {
        project,
        observations: observation?.n ?? 0,
        prompts: prompts.get(project) ?? 0,
        sessions: sessions.get(project) ?? 0,
        tasks: tasks.get(project) ?? 0,
        lastObservation: observation?.last ?? null,
        legacy: !project.includes("#"),
      };
    })
    .sort((a, b) => b.observations - a.observations || a.project.localeCompare(b.project));
}
