ALTER TABLE project_collaboration_updates
    ADD COLUMN IF NOT EXISTS withdrawn_at TIMESTAMPTZ;