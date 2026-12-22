CREATE TABLE IF NOT EXISTS livekit_webhook_events (
    event_id TEXT PRIMARY KEY,
    event_name TEXT NOT NULL,
    room_name TEXT NOT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);