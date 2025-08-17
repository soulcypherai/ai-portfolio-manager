-- First, delete the duplicate entries we just created
DELETE FROM "AvatarPersona" 
WHERE slug IN ('jonathan-king-hedra', 'jonathan-king-rpm');

-- Update the existing Jonathan King to use Hedra
UPDATE "AvatarPersona"
SET 
    provider = 'hedra',
    hedra_config = '{
        "avatar_id": "jonathan_king_001",
        "voice_settings": {
            "stability": 0.75,
            "similarity_boost": 0.85
        }
    }'::jsonb,
    cost_per_minute = 0.05,
    updated_at = NOW()
WHERE slug = 'jonathan-king';

-- Verify the update
SELECT id, name, slug, provider, cost_per_minute, hedra_config 
FROM "AvatarPersona" 
WHERE slug = 'jonathan-king';