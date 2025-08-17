-- Phase 4A: Core Infrastructure Database Schema
-- Migration: 037_phase_4a_core_infrastructure.sql

-- Create TransactionHistory table
CREATE TABLE IF NOT EXISTS "TransactionHistory" (
  id SERIAL PRIMARY KEY,
  user_address VARCHAR(42) NOT NULL,
  transaction_type VARCHAR(50) NOT NULL, -- 'purchase', 'bridge', 'swap'
  
  -- Token Information
  token_address VARCHAR(42),
  token_symbol VARCHAR(20),
  token_name VARCHAR(255),
  token_chain_id INTEGER,
  
  -- Transaction Amounts
  input_amount DECIMAL(30, 18), -- USDC amount spent
  output_amount DECIMAL(30, 18), -- Tokens received
  
  -- Chain Information
  source_chain_id INTEGER,
  destination_chain_id INTEGER,
  
  -- Transaction Hashes
  source_tx_hash VARCHAR(66),
  bridge_tx_hash VARCHAR(66),
  destination_tx_hash VARCHAR(66),
  
  -- Status & Timing
  status VARCHAR(20) DEFAULT 'pending', -- 'pending', 'completed', 'failed'
  initiated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  completed_at TIMESTAMP WITH TIME ZONE,
  
  -- Fee Information
  bridge_fee DECIMAL(20, 8),
  swap_fee DECIMAL(20, 8),
  gas_fee DECIMAL(20, 8),
  total_fee DECIMAL(20, 8),
  
  -- Additional Metadata
  quote_data JSONB, -- Store LiFi/Stargate quote details
  error_message TEXT,
  
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Create UserBalanceCache table
CREATE TABLE IF NOT EXISTS "UserBalanceCache" (
  id SERIAL PRIMARY KEY,
  user_address VARCHAR(42) NOT NULL,
  chain_id INTEGER NOT NULL,
  usdc_balance DECIMAL(30, 18) DEFAULT 0,
  last_updated TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  
  UNIQUE(user_address, chain_id)
);

-- Indexes for TransactionHistory table
CREATE INDEX IF NOT EXISTS idx_transaction_history_user_address ON "TransactionHistory"(user_address);
CREATE INDEX IF NOT EXISTS idx_transaction_history_status ON "TransactionHistory"(status);
CREATE INDEX IF NOT EXISTS idx_transaction_history_created_at ON "TransactionHistory"(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transaction_history_token_chain ON "TransactionHistory"(token_chain_id);
CREATE INDEX IF NOT EXISTS idx_transaction_history_type ON "TransactionHistory"(transaction_type);

-- Indexes for UserBalanceCache table
CREATE INDEX IF NOT EXISTS idx_user_balance_cache_address ON "UserBalanceCache"(user_address);
CREATE INDEX IF NOT EXISTS idx_user_balance_cache_chain ON "UserBalanceCache"(chain_id);
CREATE INDEX IF NOT EXISTS idx_user_balance_cache_updated ON "UserBalanceCache"(last_updated);

-- Add trigger to automatically update updated_at timestamp for TransactionHistory
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ language 'plpgsql';

CREATE TRIGGER update_transaction_history_updated_at 
    BEFORE UPDATE ON "TransactionHistory" 
    FOR EACH ROW 
    EXECUTE FUNCTION update_updated_at_column();

-- Add comments for documentation
COMMENT ON TABLE "TransactionHistory" IS 'Stores all token purchase, bridge, and swap transactions';
COMMENT ON TABLE "UserBalanceCache" IS 'Caches USDC balances across all supported chains for performance';

COMMENT ON COLUMN "TransactionHistory".transaction_type IS 'Type of transaction: purchase, bridge, or swap';
COMMENT ON COLUMN "TransactionHistory".status IS 'Current status: pending, completed, or failed';
COMMENT ON COLUMN "TransactionHistory".quote_data IS 'JSON data from LiFi/Stargate quotes for transaction details';

COMMENT ON COLUMN "UserBalanceCache".usdc_balance IS 'USDC balance in wei (18 decimals)';
COMMENT ON COLUMN "UserBalanceCache".last_updated IS 'Timestamp of last balance update for cache invalidation';
