CREATE TABLE IF NOT EXISTS message_catchup_user_state (
    conversation_id UUID NOT NULL
        REFERENCES message_conversations(conversation_id) ON DELETE CASCADE,
    firebase_uid TEXT NOT NULL,
    last_summarized_at TIMESTAMPTZ,
    last_summarized_message_id UUID,
    pending_summary_id UUID,
    pending_summary TEXT,
    pending_summary_created_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (conversation_id, firebase_uid),
    UNIQUE (pending_summary_id),
    CHECK (
        (last_summarized_at IS NULL AND last_summarized_message_id IS NULL) OR
        (last_summarized_at IS NOT NULL AND last_summarized_message_id IS NOT NULL)
    ),
    CHECK (
        (pending_summary_id IS NULL AND pending_summary IS NULL AND pending_summary_created_at IS NULL) OR
        (pending_summary_id IS NOT NULL AND pending_summary IS NOT NULL AND pending_summary_created_at IS NOT NULL)
    )
);

INSERT INTO message_catchup_user_state (
    conversation_id, firebase_uid, last_summarized_at,
    last_summarized_message_id, updated_at
)
SELECT state.conversation_id, member.firebase_uid,
       state.last_summarized_at, state.last_summarized_message_id, state.updated_at
FROM message_catchup_state state
JOIN message_conversation_members member
  ON member.conversation_id = state.conversation_id
ON CONFLICT (conversation_id, firebase_uid) DO NOTHING;
