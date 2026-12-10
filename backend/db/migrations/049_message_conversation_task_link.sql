ALTER TABLE message_conversations
    ADD COLUMN IF NOT EXISTS linked_task_id UUID
        REFERENCES project_tasks(task_id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_message_conversations_linked_task
    ON message_conversations (linked_task_id)
    WHERE linked_task_id IS NOT NULL;
