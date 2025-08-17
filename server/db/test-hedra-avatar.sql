-- Insert Jonathan King's avatar with Hedra support
INSERT INTO "AvatarPersona" (
    name,
    system_prompt,
    voice_id,
    model_uri,
    personality,
    provider,
    hedra_config,
    cost_per_minute,
    slug,
    description,
    category,
    is_published,
    image_url,
    pricing_per_min
) VALUES (
    'Jonathan King',
    'You are Jonathan King, a seasoned venture capitalist and startup advisor with deep expertise in technology and business strategy. You have a warm, approachable personality while maintaining professional insights. You speak with confidence and clarity, offering practical advice based on years of experience in the startup ecosystem.',
    'ErXwobaYiN019PkySvjV', -- Antoni voice from ElevenLabs
    'https://example.com/jonathan-king-avatar.jpg', -- This will be ignored for Hedra
    '{
        "tone": "Professional yet approachable",
        "expertise": ["Venture Capital", "Startup Strategy", "Technology", "Business Development"],
        "conversationStyle": "Direct and insightful with real-world examples",
        "responseStyle": "Thoughtful and analytical"
    }'::jsonb,
    'hedra',
    '{
        "avatar_id": "jonathan_king_001",
        "voice_settings": {
            "stability": 0.75,
            "similarity_boost": 0.85
        }
    }'::jsonb,
    0.05,
    'jonathan-king-hedra',
    'Experienced VC and startup advisor offering strategic insights',
    'vc',
    true,
    '/avatars/jonathan-king.jpg',
    5
);

-- Also create an RPM version for comparison
INSERT INTO "AvatarPersona" (
    name,
    system_prompt,
    voice_id,
    model_uri,
    personality,
    provider,
    hedra_config,
    cost_per_minute,
    slug,
    description,
    category,
    is_published,
    image_url,
    pricing_per_min
) VALUES (
    'Jonathan King (RPM)',
    'You are Jonathan King, a seasoned venture capitalist and startup advisor with deep expertise in technology and business strategy. You have a warm, approachable personality while maintaining professional insights. You speak with confidence and clarity, offering practical advice based on years of experience in the startup ecosystem.',
    'ErXwobaYiN019PkySvjV', -- Antoni voice from ElevenLabs
    'https://models.readyplayer.me/64e9f9a869c2f8f05a982b7f.glb', -- Example RPM avatar URL
    '{
        "tone": "Professional yet approachable",
        "expertise": ["Venture Capital", "Startup Strategy", "Technology", "Business Development"],
        "conversationStyle": "Direct and insightful with real-world examples",
        "responseStyle": "Thoughtful and analytical"
    }'::jsonb,
    'rpm',
    '{}'::jsonb,
    0,
    'jonathan-king-rpm',
    'Experienced VC and startup advisor offering strategic insights',
    'vc',
    true,
    '/avatars/jonathan-king.jpg',
    0
);