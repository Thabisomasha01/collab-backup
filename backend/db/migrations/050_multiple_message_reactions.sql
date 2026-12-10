DROP INDEX IF EXISTS idx_message_reactions_one_per_user;

ALTER TABLE message_reactions
    DROP CONSTRAINT IF EXISTS message_reactions_emoji_check;

ALTER TABLE message_reactions
    ADD CONSTRAINT message_reactions_emoji_check
    CHECK (emoji IN ('👍', '❤️', '😂', '😮', '🎉', '🙏', '🔥', '👏', '✅', '👀', '🙌', '🤔', '😄'));