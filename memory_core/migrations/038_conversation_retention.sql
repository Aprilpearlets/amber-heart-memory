ALTER TABLE memory_core.space_policies ALTER COLUMN conversation_retention_days DROP DEFAULT;

UPDATE memory_core.space_policies SET conversation_retention_days=NULL
WHERE conversation_retention_days=30;
