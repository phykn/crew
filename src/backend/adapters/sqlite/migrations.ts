// Each entry runs once, in order; PRAGMA user_version remembers how many have run
export const MIGRATIONS = [
  `CREATE TABLE projects (
     id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, name TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'manual',
     added_at TEXT NOT NULL);
   CREATE TABLE sessions (
     id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
     number INTEGER NOT NULL, title TEXT, created_at TEXT NOT NULL, UNIQUE (project_id, number));
   CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE members (
     id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
     key TEXT NOT NULL, nickname TEXT NOT NULL, model TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'hired' CHECK (status IN ('hired', 'unhired')), config TEXT NOT NULL DEFAULT '{}',
     temp INTEGER NOT NULL DEFAULT 0, leaving INTEGER NOT NULL DEFAULT 0, UNIQUE (project_id, key));
   CREATE TABLE permission_changes (
     id INTEGER PRIMARY KEY, member_id INTEGER NOT NULL REFERENCES members (id) ON DELETE CASCADE,
     change TEXT NOT NULL, at TEXT NOT NULL);
   CREATE TABLE agent_sessions (
     id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
     member_id INTEGER NOT NULL REFERENCES members (id) ON DELETE CASCADE, claude_id TEXT, model TEXT,
     created_at TEXT NOT NULL, UNIQUE (session_id, member_id));
   CREATE TABLE tasks (
     id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
     kind TEXT NOT NULL, title TEXT NOT NULL, request TEXT NOT NULL, workflow TEXT NOT NULL,
     status TEXT NOT NULL, stage TEXT NOT NULL DEFAULT '', baseline TEXT NOT NULL DEFAULT '{}',
     created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
   CREATE TABLE questions (
     id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL REFERENCES sessions (id) ON DELETE CASCADE, task_id INTEGER,
     kind TEXT NOT NULL CHECK (kind IN ('approval', 'choice')), say TEXT NOT NULL, options TEXT NOT NULL,
     payload TEXT NOT NULL DEFAULT '{}', answer TEXT, created_at TEXT NOT NULL, answered_at TEXT);
   CREATE TABLE messages (
     id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
     author TEXT NOT NULL CHECK (author IN ('user', 'secretary')), text TEXT NOT NULL, say TEXT,
     question_id INTEGER REFERENCES questions (id), task_id INTEGER, created_at TEXT NOT NULL);
   CREATE TABLE message_images (
     message_id INTEGER NOT NULL REFERENCES messages (id) ON DELETE CASCADE, n INTEGER NOT NULL,
     media_type TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (message_id, n));
   CREATE TABLE events (
     id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL REFERENCES sessions (id) ON DELETE CASCADE, task_id INTEGER,
     member_id INTEGER REFERENCES members (id), kind TEXT NOT NULL, say TEXT NOT NULL, detail TEXT, at TEXT NOT NULL);
   CREATE TABLE runs (
     id INTEGER PRIMARY KEY, agent_session_id INTEGER NOT NULL REFERENCES agent_sessions (id) ON DELETE CASCADE,
     task_id INTEGER REFERENCES tasks (id) ON DELETE SET NULL, side INTEGER NOT NULL DEFAULT 0,
     model TEXT NOT NULL, started_at TEXT NOT NULL, ended_at TEXT,
     status TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed', 'stopped', 'limit')),
     turns INTEGER NOT NULL DEFAULT 0, input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
     cost_usd REAL NOT NULL DEFAULT 0, error TEXT);
   CREATE TABLE versions (
     id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
     files TEXT NOT NULL, snapshot TEXT NOT NULL, created_at TEXT NOT NULL);
   CREATE TABLE step_runs (
     id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES tasks (id) ON DELETE CASCADE, step_id TEXT NOT NULL,
     member_id INTEGER NOT NULL REFERENCES members (id), status TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed', 'stopped')),
     verdict TEXT CHECK (verdict IN ('pass', 'rework')), handback TEXT, error TEXT,
     version_id INTEGER REFERENCES versions (id), started_at TEXT NOT NULL, ended_at TEXT);
   CREATE TABLE requests (
     id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES tasks (id) ON DELETE CASCADE, step_id TEXT NOT NULL,
     from_member INTEGER NOT NULL REFERENCES members (id), to_role TEXT NOT NULL, expected TEXT NOT NULL,
     thread TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL);
   CREATE TABLE assignees (
     task_id INTEGER NOT NULL REFERENCES tasks (id) ON DELETE CASCADE, step_id TEXT NOT NULL,
     member_id INTEGER NOT NULL REFERENCES members (id), PRIMARY KEY (task_id, step_id));
   CREATE TABLE workflow_versions (
     id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects (id) ON DELETE CASCADE, kind TEXT NOT NULL,
     version INTEGER NOT NULL, rules TEXT NOT NULL, layout TEXT, author TEXT NOT NULL, reason TEXT, created_at TEXT NOT NULL,
     UNIQUE (project_id, kind, version));`,
  `ALTER TABLE agent_sessions ADD COLUMN opencode_id TEXT;
   ALTER TABLE agent_sessions ADD COLUMN opencode_model TEXT;
   ALTER TABLE runs ADD COLUMN engine TEXT NOT NULL DEFAULT 'claude';`,
  `ALTER TABLE tasks ADD COLUMN dismissed INTEGER NOT NULL DEFAULT 0;`,
  // OpenCode 1 keeps its sessions apart from OpenCode 2's, so each member starts anew there and is handed what came before
  `UPDATE agent_sessions SET opencode_model = NULL;`,
  // Every screen reads its rows by session or task, and a delete looks for what points at each row it takes
  `CREATE INDEX messages_session ON messages (session_id);
   CREATE INDEX messages_question ON messages (question_id);
   CREATE INDEX questions_session ON questions (session_id);
   CREATE INDEX events_session ON events (session_id);
   CREATE INDEX events_task ON events (task_id);
   CREATE INDEX tasks_session ON tasks (session_id);
   CREATE INDEX step_runs_task ON step_runs (task_id);
   CREATE INDEX step_runs_version ON step_runs (version_id);
   CREATE INDEX versions_task ON versions (task_id);
   CREATE INDEX requests_task ON requests (task_id);
   CREATE INDEX runs_agent_session ON runs (agent_session_id);
   CREATE INDEX runs_task ON runs (task_id);`,
  // A run cut by a restart was never closed before, and an old one must not be told as cut by the last
  `UPDATE runs SET status = 'stopped' WHERE status = 'running';`,
  // A task used to hold the hash of every project file twice over, in rows the lists read. The whole project is now kept
  // once and shared, and a task keeps what differed from it. Only a task's latest version is ever compared with
  `CREATE TABLE snapshots (
     id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects (id) ON DELETE CASCADE, files TEXT NOT NULL);
   CREATE TABLE task_snapshots (
     task_id INTEGER NOT NULL REFERENCES tasks (id) ON DELETE CASCADE, version_id INTEGER NOT NULL DEFAULT 0,
     snapshot_id INTEGER NOT NULL REFERENCES snapshots (id), changes TEXT NOT NULL, PRIMARY KEY (task_id, version_id));
   UPDATE versions SET snapshot = '' WHERE id NOT IN (SELECT MAX(id) FROM versions GROUP BY task_id);
   INSERT INTO snapshots SELECT 2 * t.id, s.project_id, t.baseline FROM tasks t JOIN sessions s ON s.id = t.session_id;
   INSERT INTO task_snapshots SELECT id, 0, 2 * id, '{}' FROM tasks;
   ALTER TABLE tasks DROP COLUMN baseline;
   INSERT INTO snapshots SELECT 2 * t.id + 1, s.project_id, v.snapshot
     FROM versions v JOIN tasks t ON t.id = v.task_id JOIN sessions s ON s.id = t.session_id WHERE v.snapshot <> '';
   INSERT INTO task_snapshots SELECT task_id, id, 2 * task_id + 1, '{}' FROM versions WHERE snapshot <> '';
   ALTER TABLE versions DROP COLUMN snapshot;
   CREATE INDEX snapshots_project ON snapshots (project_id);
   CREATE INDEX task_snapshots_snapshot ON task_snapshots (snapshot_id);
   CREATE INDEX events_member ON events (member_id);
   CREATE INDEX step_runs_member ON step_runs (member_id);
   CREATE INDEX agent_sessions_member ON agent_sessions (member_id);
   CREATE INDEX requests_member ON requests (from_member);
   CREATE INDEX assignees_member ON assignees (member_id);`,
  `ALTER TABLE members ADD COLUMN open_model TEXT;`,
];
