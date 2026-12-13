ALTER TABLE memory_core.space_policies
    ADD COLUMN recall_sentinel_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN recall_sentinel_names text NOT NULL DEFAULT '';
