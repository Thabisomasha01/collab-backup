CREATE TABLE IF NOT EXISTS google_calendar_connections (
    firebase_uid TEXT PRIMARY KEY,
    google_email TEXT NOT NULL,
    encrypted_refresh_token TEXT NOT NULL,
    calendar_id TEXT NOT NULL DEFAULT 'primary',
    connected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS google_calendar_oauth_states (
    state_hash TEXT PRIMARY KEY,
    firebase_uid TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_google_calendar_oauth_states_expiry
    ON google_calendar_oauth_states (expires_at);

CREATE TABLE IF NOT EXISTS google_calendar_event_mappings (
    firebase_uid TEXT NOT NULL REFERENCES google_calendar_connections(firebase_uid) ON DELETE CASCADE,
    collab_item_type TEXT NOT NULL,
    collab_item_id TEXT NOT NULL,
    google_calendar_id TEXT NOT NULL DEFAULT 'primary',
    google_event_id TEXT NOT NULL,
    source_hash TEXT NOT NULL,
    last_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    sync_status TEXT NOT NULL DEFAULT 'synced',
    PRIMARY KEY (firebase_uid, collab_item_type, collab_item_id),
    UNIQUE (firebase_uid, google_calendar_id, google_event_id)
);

CREATE INDEX IF NOT EXISTS idx_google_calendar_mappings_google_event
    ON google_calendar_event_mappings (firebase_uid, google_calendar_id, google_event_id);
