ALTER TABLE project_tasks
    ADD COLUMN IF NOT EXISTS assignee_firebase_uids TEXT[] NOT NULL DEFAULT '{}';

UPDATE project_tasks
SET assignee_firebase_uids = ARRAY[assignee_firebase_uid]
WHERE assignee_firebase_uid IS NOT NULL
  AND cardinality(assignee_firebase_uids) = 0;

CREATE INDEX IF NOT EXISTS idx_project_tasks_assignees
    ON project_tasks USING GIN (assignee_firebase_uids);
