ALTER TABLE memory_core.space_policies
    ADD COLUMN summary_retention_days integer CHECK (summary_retention_days > 0),
    ADD COLUMN diary_retention_days integer CHECK (diary_retention_days > 0);
