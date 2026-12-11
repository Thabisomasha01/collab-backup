ALTER TABLE messages
    ADD COLUMN IF NOT EXISTS sender_type TEXT NOT NULL DEFAULT 'user';

ALTER TABLE messages
    ADD CONSTRAINT messages_sender_type_check
    CHECK (sender_type IN ('user', 'bot'));

CREATE TABLE IF NOT EXISTS message_catchup_state (
    conversation_id UUID PRIMARY KEY
        REFERENCES message_conversations(conversation_id) ON DELETE CASCADE,
    last_summarized_at TIMESTAMPTZ,
    last_summarized_message_id UUID,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (
        (last_summarized_at IS NULL AND last_summarized_message_id IS NULL) OR
        (last_summarized_at IS NOT NULL AND last_summarized_message_id IS NOT NULL)
    )
);
