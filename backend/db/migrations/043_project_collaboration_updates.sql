CREATE TABLE IF NOT EXISTS project_collaboration_updates (
    update_id UUID PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
    task_id UUID REFERENCES project_tasks(task_id) ON DELETE SET NULL,
    author_firebase_uid TEXT NOT NULL,
    recipient_firebase_uid TEXT,
    update_type TEXT NOT NULL CHECK (
        update_type IN ('blocker', 'help_request', 'project_update', 'date_change_request')
    ),
    body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
    requested_due_date DATE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_project_collaboration_updates_project_created
    ON project_collaboration_updates (project_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_project_collaboration_updates_recipient
    ON project_collaboration_updates (recipient_firebase_uid, created_at DESC)
    WHERE recipient_firebase_uid IS NOT NULL;
