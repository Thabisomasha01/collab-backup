ALTER TABLE message_calls
    ADD COLUMN IF NOT EXISTS room_name TEXT,
    ADD COLUMN IF NOT EXISTS room_url TEXT;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_name = 'message_calls'
          AND column_name = 'daily_room_name'
    ) THEN
        UPDATE message_calls
        SET room_name = COALESCE(room_name, daily_room_name, call_id::text);
    ELSE
        UPDATE message_calls
        SET room_name = COALESCE(room_name, call_id::text);
    END IF;
END $$;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_name = 'message_calls'
          AND column_name = 'daily_room_url'
    ) THEN
        UPDATE message_calls
        SET room_url = COALESCE(room_url, daily_room_url, '');
    ELSE
        UPDATE message_calls
        SET room_url = COALESCE(room_url, '');
    END IF;
END $$;

ALTER TABLE message_calls
    ALTER COLUMN room_name SET NOT NULL,
    ALTER COLUMN room_url SET NOT NULL;

ALTER TABLE message_calls
    DROP COLUMN IF EXISTS daily_room_name,
    DROP COLUMN IF EXISTS daily_room_url;
