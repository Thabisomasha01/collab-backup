ALTER TABLE notifications
    ADD COLUMN IF NOT EXISTS related_collaboration_update_id UUID
        REFERENCES project_collaboration_updates(update_id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_notifications_collaboration_update
    ON notifications (related_collaboration_update_id)
    WHERE related_collaboration_update_id IS NOT NULL;