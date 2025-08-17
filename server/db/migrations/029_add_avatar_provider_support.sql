-- Add support for multiple avatar providers (RPM and Hedra)

-- Add provider column to AvatarPersona
ALTER TABLE "AvatarPersona" 
ADD COLUMN IF NOT EXISTS provider VARCHAR(10) DEFAULT 'rpm' CHECK (provider IN ('rpm', 'hedra'));

-- Add Hedra-specific configuration
ALTER TABLE "AvatarPersona" 
ADD COLUMN IF NOT EXISTS hedra_config JSONB DEFAULT '{}';

-- Add cost configuration for paid providers
ALTER TABLE "AvatarPersona" 
ADD COLUMN IF NOT EXISTS cost_per_minute DECIMAL(10,4) DEFAULT 0;

-- Add fallback option
ALTER TABLE "AvatarPersona" 
ADD COLUMN IF NOT EXISTS fallback_to_rpm BOOLEAN DEFAULT true;

-- Add monthly cost limit
ALTER TABLE "AvatarPersona" 
ADD COLUMN IF NOT EXISTS monthly_cost_limit DECIMAL(10,2) DEFAULT 100.00;

-- Add provider tracking to CallSession
ALTER TABLE "CallSession" 
ADD COLUMN IF NOT EXISTS avatar_provider VARCHAR(10);

-- Add session cost tracking
ALTER TABLE "CallSession" 
ADD COLUMN IF NOT EXISTS session_cost DECIMAL(10,4) DEFAULT 0;

-- Add duration tracking
ALTER TABLE "CallSession" 
ADD COLUMN IF NOT EXISTS duration_seconds INT DEFAULT 0;

-- Create cost tracking table
CREATE TABLE IF NOT EXISTS "AvatarCost" (
  id SERIAL PRIMARY KEY,
  avatar_id UUID NOT NULL REFERENCES "AvatarPersona"(id),
  session_id UUID NOT NULL REFERENCES "CallSession"(id),
  provider VARCHAR(10) NOT NULL,
  duration_seconds INT NOT NULL,
  cost DECIMAL(10,4) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Add index for cost queries
CREATE INDEX IF NOT EXISTS idx_avatar_cost_session ON "AvatarCost"(session_id);
CREATE INDEX IF NOT EXISTS idx_avatar_cost_avatar ON "AvatarCost"(avatar_id);
CREATE INDEX IF NOT EXISTS idx_avatar_cost_created ON "AvatarCost"(created_at);

-- Update existing credit transactions to support session references
ALTER TABLE "CreditTransaction" 
ADD COLUMN IF NOT EXISTS call_session_id UUID REFERENCES "CallSession"(id);

-- Create index for session-based credit queries
CREATE INDEX IF NOT EXISTS idx_credit_transaction_session ON "CreditTransaction"(call_session_id);

-- Sample Hedra avatar configuration
/*
UPDATE "AvatarPersona" 
SET 
  provider = 'hedra',
  hedra_config = '{
    "avatarId": "hedra-avatar-uuid",
    "voiceId": "hedra-voice-uuid",
    "voiceProvider": "hedra",
    "enableVoiceCloning": false,
    "lipSyncMethod": "phoneme"
  }'::jsonb,
  cost_per_minute = 0.05,
  fallback_to_rpm = true
WHERE slug = 'example-hedra-avatar';
*/