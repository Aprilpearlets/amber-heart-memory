ALTER TABLE memory_core.source_materials
    ADD COLUMN supplement jsonb,
    ADD CONSTRAINT source_materials_supplement_shape CHECK (supplement IS NULL OR (
        material_kind = 'chat' AND jsonb_typeof(supplement) = 'object'
        AND supplement ?& ARRAY['batch_id', 'turn_ids', 'segment_ids']
        AND jsonb_typeof(supplement->'batch_id') = 'string'
        AND jsonb_typeof(supplement->'turn_ids') = 'array'
        AND jsonb_typeof(supplement->'segment_ids') = 'array'
    ));

CREATE INDEX source_materials_supplement_batch
    ON memory_core.source_materials (bot_id, (supplement->>'batch_id'))
    WHERE supplement IS NOT NULL;
