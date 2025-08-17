-- Migration 037: Fix TrendingTokens data types
-- Update BIGINT columns to DECIMAL to handle floating point market data

-- Drop the table and recreate with correct types
DROP TABLE IF EXISTS "TrendingTokens";

-- Recreate with correct data types
CREATE TABLE IF NOT EXISTS "TrendingTokens" (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  coingecko_coin_id VARCHAR(255) NOT NULL,
  token_address VARCHAR(255) NOT NULL,
  chain_id VARCHAR(50) NOT NULL, -- eth, avax, arbitrum, optimism, base
  chain_name VARCHAR(100) NOT NULL,
  
  -- Token Information
  name VARCHAR(255) NOT NULL,
  symbol VARCHAR(50) NOT NULL,
  image_url TEXT,
  decimals INTEGER,
  
  -- Market Data (from CoinGecko /coins/markets) - Updated to DECIMAL
  current_price DECIMAL(20, 8),
  market_cap DECIMAL(30, 8),
  market_cap_rank INTEGER,
  total_volume DECIMAL(30, 8),
  high_24h DECIMAL(20, 8),
  low_24h DECIMAL(20, 8),
  price_change_24h DECIMAL(20, 8),
  price_change_percentage_24h DECIMAL(10, 4),
  market_cap_change_24h DECIMAL(30, 8),
  market_cap_change_percentage_24h DECIMAL(10, 4),
  circulating_supply DECIMAL(30, 8),
  total_supply DECIMAL(30, 8),
  max_supply DECIMAL(30, 8),
  ath DECIMAL(20, 8),
  ath_change_percentage DECIMAL(10, 4),
  ath_date TIMESTAMP WITH TIME ZONE,
  atl DECIMAL(20, 8),
  atl_change_percentage DECIMAL(10, 4),
  atl_date TIMESTAMP WITH TIME ZONE,
  
  -- Metadata
  last_updated TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_trending_tokens_chain_id ON "TrendingTokens"(chain_id);
CREATE INDEX IF NOT EXISTS idx_trending_tokens_coingecko_coin_id ON "TrendingTokens"(coingecko_coin_id);
CREATE INDEX IF NOT EXISTS idx_trending_tokens_price_change_24h ON "TrendingTokens"(price_change_percentage_24h DESC);
CREATE INDEX IF NOT EXISTS idx_trending_tokens_last_updated ON "TrendingTokens"(last_updated);

-- Add unique constraint to prevent duplicates
ALTER TABLE "TrendingTokens" ADD CONSTRAINT unique_token_per_chain 
UNIQUE (coingecko_coin_id, chain_id);

-- Create updated_at trigger
CREATE OR REPLACE FUNCTION update_trending_tokens_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.last_updated = CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_trending_tokens_updated_at
    BEFORE UPDATE ON "TrendingTokens"
    FOR EACH ROW
    EXECUTE FUNCTION update_trending_tokens_updated_at();
