ALTER TABLE message_calls
    ADD COLUMN IF NOT EXISTS state_version BIGINT NOT NULL DEFAULT 1;

CREATE OR REPLACE FUNCTION increment_message_call_state_version_on_update()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.state_version := OLD.state_version + 1;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION increment_message_call_state_version_on_participant_change()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    target_call_id UUID;
BEGIN
    IF TG_OP = 'DELETE' THEN
        target_call_id := OLD.call_id;
        UPDATE message_calls
        SET state_version = state_version + 1
        WHERE call_id = target_call_id;
    ELSIF TG_OP = 'UPDATE' THEN
        target_call_id := NEW.call_id;
        UPDATE message_calls
        SET state_version = state_version + 1
        WHERE call_id = target_call_id;
        IF NEW.call_id IS DISTINCT FROM OLD.call_id THEN
            UPDATE message_calls
            SET state_version = state_version + 1
            WHERE call_id = OLD.call_id;
        END IF;
    ELSE
        target_call_id := NEW.call_id;
        UPDATE message_calls
        SET state_version = state_version + 1
        WHERE call_id = target_call_id;
    END IF;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS message_calls_state_version_update ON message_calls;
CREATE TRIGGER message_calls_state_version_update
    BEFORE UPDATE ON message_calls
    FOR EACH ROW
    EXECUTE FUNCTION increment_message_call_state_version_on_update();

DROP TRIGGER IF EXISTS message_call_participants_state_version_change ON message_call_participants;
CREATE TRIGGER message_call_participants_state_version_change
    AFTER INSERT OR UPDATE OR DELETE ON message_call_participants
    FOR EACH ROW
    EXECUTE FUNCTION increment_message_call_state_version_on_participant_change();