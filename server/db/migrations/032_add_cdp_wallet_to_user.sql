-- Add CDP wallet address to User table
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS cdp_wallet_address TEXT;
