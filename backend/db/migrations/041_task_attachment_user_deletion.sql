UPDATE project_tasks
SET description_attachments = COALESCE((
    SELECT jsonb_agg(
        attachment.value || jsonb_build_object('id', gen_random_uuid()::text)
        ORDER BY attachment.ordinality
    )
    FROM jsonb_array_elements(description_attachments)
        WITH ORDINALITY AS attachment(value, ordinality)
), '[]'::jsonb);

UPDATE project_tasks
SET task_submission_attachments = COALESCE((
    SELECT jsonb_agg(
        attachment.value || jsonb_build_object('id', gen_random_uuid()::text)
        ORDER BY attachment.ordinality
    )
    FROM jsonb_array_elements(task_submission_attachments)
        WITH ORDINALITY AS attachment(value, ordinality)
), '[]'::jsonb);

CREATE TABLE IF NOT EXISTS project_task_attachment_deletions (
    task_id UUID NOT NULL REFERENCES project_tasks(task_id) ON DELETE CASCADE,
    attachment_id TEXT NOT NULL,
    attachment_source TEXT NOT NULL
        CHECK (attachment_source IN ('description', 'submission')),
    firebase_uid TEXT NOT NULL,
    deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (task_id, attachment_source, attachment_id, firebase_uid)
);

CREATE INDEX IF NOT EXISTS idx_task_attachment_deletions_lookup
    ON project_task_attachment_deletions (task_id, attachment_source, attachment_id);
