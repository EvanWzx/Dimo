-- Bind retries to the group selected at submission time.
ALTER TABLE review_submissions ADD COLUMN target_group_space_id TEXT;

-- A durable collaboration message establishes the original destination for
-- submissions written before the target was recorded explicitly.
UPDATE review_submissions AS review
SET target_group_space_id = (
    SELECT message.space_id
    FROM collaboration_space_messages AS message
    WHERE message.id = COALESCE(review.group_message_id, review.id)
)
WHERE review.target_kind IN ('desk', 'bot');
