CREATE TABLE IF NOT EXISTS message_call_reads (
    call_id UUID NOT NULL REFERENCES message_calls(call_id) ON DELETE CASCADE,
    firebase_uid TEXT NOT NULL,
    seen_at TIMESTAMPTZ,
    PRIMARY KEY (call_id, firebase_uid)
);

CREATE INDEX IF NOT EXISTS idx_message_call_reads_unseen_user
    ON message_call_reads (firebase_uid, call_id)
    WHERE seen_at IS NULL;

INSERT INTO message_call_reads (call_id, firebase_uid, seen_at)
SELECT calls.call_id, member.firebase_uid, NOW()
FROM message_calls calls
JOIN message_conversation_members member
    ON member.conversation_id = calls.conversation_id
ON CONFLICT (call_id, firebase_uid) DO NOTHING;
