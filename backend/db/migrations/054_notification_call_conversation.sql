ALTER TABLE notifications
    ADD COLUMN IF NOT EXISTS related_conversation_id UUID
        REFERENCES message_conversations(conversation_id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_notifications_unread_missed_calls
    ON notifications (recipient_firebase_uid, related_conversation_id)
    WHERE type = 'missed_call' AND is_read = FALSE;

WITH matched_notifications AS (
        SELECT notification.id AS notification_id,
                     call.conversation_id,
                     ROW_NUMBER() OVER (
                             PARTITION BY notification.id
                             ORDER BY ABS(EXTRACT(EPOCH FROM (
                                     notification.created_at - COALESCE(call.ended_at, call.created_at)
                             )))
                     ) AS match_rank
        FROM notifications notification
        JOIN LATERAL (
                SELECT calls.conversation_id, calls.created_at, calls.ended_at
                FROM message_calls calls
                JOIN message_call_participants participant
                    ON participant.call_id = calls.call_id
                 AND participant.firebase_uid = notification.recipient_firebase_uid
                 AND participant.status = 'missed'
                WHERE calls.status = 'missed'
                    AND notification.detail = COALESCE(calls.caller_name, 'A teammate') || ' called you.'
                    AND ABS(EXTRACT(EPOCH FROM (
                            notification.created_at - COALESCE(calls.ended_at, calls.created_at)
                    ))) <= 600
                ORDER BY ABS(EXTRACT(EPOCH FROM (
                        notification.created_at - COALESCE(calls.ended_at, calls.created_at)
                )))
                LIMIT 1
        ) call ON TRUE
        WHERE notification.type = 'missed_call'
            AND notification.related_conversation_id IS NULL
)
UPDATE notifications notification
SET related_conversation_id = matched.conversation_id
FROM matched_notifications matched
WHERE notification.id = matched.notification_id
    AND matched.match_rank = 1;