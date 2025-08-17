// CDP Wallet Service - Manages Coinbase CDP wallets for users
import { CdpClient } from "@coinbase/cdp-sdk";
import dotenv from "dotenv";
import { createWalletClient, http } from "viem";
import { toAccount } from "viem/accounts";
import { base, baseSepolia } from "viem/chains";

import pool from "../db/index.js";

dotenv.config();

class CdpWalletService {
  constructor() {
    this.cdp = null;
    this.initialized = false;
  }

  /**
   * Initialize CDP client
   */
  async initialize() {
    if (this.initialized) return;

    try {
      this.cdp = new CdpClient({
        apiKeyId: process.env.CDP_API_KEY_ID,
        apiKeySecret: process.env.CDP_API_KEY_SECRET,
        walletSecret: process.env.CDP_WALLET_SECRET,
      });

      this.initialized = true;
      console.log("✅ CDP Wallet Service initialized");
    } catch (error) {
      console.error(
        "❌ Failed to initialize CDP Wallet Service:",
        error.message,
      );
      throw error;
    }
  }

  /**
   * Create a CDP wallet for a user using their ID as account name
   * @param {string} userId - User ID from database
   * @returns {Object} Wallet creation result
   */
  async createWalletForUser(userId) {
    await this.initialize();

    try {
      console.log(`🔄 Creating CDP wallet for user: ${userId}`);

      // Create CDP-compatible account name (alphanumeric + hyphens, 2-36 chars)
      const accountName = this.generateCdpAccountName(userId);
      console.log(`📋 Using CDP account name: ${accountName}`);

      // Create or get CDP account
      const account = await this.cdp.evm.getOrCreateAccount({
        name: accountName,
      });

      console.log(`✅ CDP account created for user ${userId}`);
      console.log(`📍 CDP Account Address: ${account.address}`);

      // Convert to viem account for future web3 operations
      const viemAccount = toAccount(account);

      // Choose network based on environment
      const isTestnet = process.env.CDP_WALLET_NETWORK === "base-sepolia";
      const chain = isTestnet ? baseSepolia : base;
      const rpcUrl =
        process.env.RPC_PROVIDER_URL ||
        (isTestnet ? "https://sepolia.base.org" : "https://mainnet.base.org");

      // Create wallet client for web3 operations
      const walletClient = createWalletClient({
        account: viemAccount,
        transport: http(rpcUrl),
        chain: chain,
      });

      // Request testnet funds if on testnet
      if (isTestnet) {
        try {
          console.log(`🔄 Requesting testnet ETH for user ${userId}...`);
          const { transactionHash } = await this.cdp.evm.requestFaucet({
            address: account.address,
            network: "base-sepolia",
            token: "eth",
          });
          console.log(
            `✅ Testnet ETH requested for user ${userId}, TX: ${transactionHash}`,
          );
        } catch (faucetError) {
          console.warn(
            `⚠️ Failed to request testnet ETH for user ${userId}:`,
            faucetError.message,
          );
        }
      }

      return {
        userId,
        accountName,
        cdpAddress: account.address,
        viemAddress: viemAccount.address,
        chain: chain.name,
        isTestnet,
        cdpAccount: account,
        viemAccount: viemAccount,
        walletClient: walletClient,
      };
    } catch (error) {
      console.error(
        `❌ Error creating CDP wallet for user ${userId}:`,
        error.message,
      );
      throw error;
    }
  }

  /**
   * Get existing CDP wallet for a user
   * @param {string} userId - User ID from database
   * @returns {Object|null} Wallet info or null if not found
   */
  async getWalletForUser(userId) {
    await this.initialize();

    try {
      const accountName = this.generateCdpAccountName(userId);

      // Try to get existing account
      const account = await this.cdp.evm.getOrCreateAccount({
        name: accountName,
      });

      if (!account) {
        return null;
      }

      const viemAccount = toAccount(account);
      const isTestnet = process.env.CDP_WALLET_NETWORK === "base-sepolia";
      const chain = isTestnet ? baseSepolia : base;
      const rpcUrl =
        process.env.RPC_PROVIDER_URL ||
        (isTestnet ? "https://sepolia.base.org" : "https://mainnet.base.org");

      // Create wallet client for web3 operations
      const walletClient = createWalletClient({
        account: viemAccount,
        transport: http(rpcUrl),
        chain: chain,
      });

      return {
        userId,
        accountName,
        cdpAddress: account.address,
        viemAddress: viemAccount.address,
        chain: chain.name,
        isTestnet,
        cdpAccount: account,
        viemAccount: viemAccount,
        walletClient: walletClient, // Include wallet client for LiFi
      };
    } catch (error) {
      console.error(
        `❌ Error getting CDP wallet for user ${userId}:`,
        error.message,
      );
      return null;
    }
  }

  /**
   * Update user record with CDP wallet address
   * @param {string} userId - User ID
   * @param {string} cdpAddress - CDP wallet address
   */
  async updateUserWithCdpWallet(userId, cdpAddress) {
    try {
      await pool.query(
        'UPDATE "User" SET cdp_wallet_address = $1, updated_at = NOW() WHERE id = $2',
        [cdpAddress, userId],
      );
      console.log(
        `✅ Updated user ${userId} with CDP wallet address: ${cdpAddress}`,
      );
    } catch (error) {
      console.error(
        `❌ Error updating user ${userId} with CDP wallet:`,
        error.message,
      );
      throw error;
    }
  }

  /**
   * Get wallet balance for a user
   * @param {string} userId - User ID
   * @returns {Object} Balance information
   */
  async getWalletBalance(userId) {
    await this.initialize();

    try {
      const walletInfo = await this.getWalletForUser(userId);
      if (!walletInfo) {
        throw new Error("Wallet not found for user");
      }

      const { createPublicClient } = await import("viem");
      const isTestnet = process.env.CDP_WALLET_NETWORK === "base-sepolia";
      const chain = isTestnet ? baseSepolia : base;
      const rpcUrl =
        process.env.RPC_PROVIDER_URL ||
        (isTestnet ? "https://sepolia.base.org" : "https://mainnet.base.org");

      const publicClient = createPublicClient({
        transport: http(rpcUrl),
        chain: chain,
      });

      const balance = await publicClient.getBalance({
        address: walletInfo.viemAddress,
      });

      return {
        address: walletInfo.cdpAddress,
        balance: balance.toString(),
        balanceEth: balance / BigInt(10 ** 18),
        chain: chain.name,
      };
    } catch (error) {
      console.error(
        `❌ Error getting wallet balance for user ${userId}:`,
        error.message,
      );
      throw error;
    }
  }

  /**
   * Create a wallet client for a specific chain using the user's CDP account
   * @param {string} userId - User ID
   * @param {number} chainId - Target chain ID
   * @param {Object} chainConfig - Viem chain configuration
   * @param {string} rpcUrl - RPC URL for the chain
   * @returns {Object} Wallet client for the specified chain
   */
  async getWalletClientForChain(userId, chainId, chainConfig, rpcUrl) {
    await this.initialize();

    try {
      const walletInfo = await this.getWalletForUser(userId);
      if (!walletInfo) {
        throw new Error(`Wallet not found for user ${userId}`);
      }

      // Create wallet client for the specific chain
      const walletClient = createWalletClient({
        account: walletInfo.viemAccount,
        chain: chainConfig,
        transport: http(rpcUrl),
      });

      console.log(
        `✅ Created wallet client for user ${userId} on chain ${chainId}`,
      );

      return {
        walletClient,
        account: walletInfo.viemAccount,
        address: walletInfo.viemAddress,
        chainId,
        chainName: chainConfig.name,
      };
    } catch (error) {
      console.error(
        `❌ Error creating wallet client for user ${userId} on chain ${chainId}:`,
        error.message,
      );
      throw error;
    }
  }

  /**
   * Execute a token trade using CDP wallet
   * @param {string} userId - User ID
   * @param {string} fromAsset - From asset ID (e.g., 'usdc', 'eth')
   * @param {string} toAsset - To asset ID (e.g., 'eth', 'usdc')
   * @param {string} amount - Amount to trade
   * @returns {Object} Trade result
   */
  async executeSwap(userId, fromAsset, toAsset, amount) {
    await this.initialize();

    try {
      const walletInfo = await this.getWalletForUser(userId);
      if (!walletInfo) {
        throw new Error("Wallet not found for user");
      }

      console.log(
        `   🔄 Executing CDP trade: ${amount} ${fromAsset.toUpperCase()} → ${toAsset.toUpperCase()}`,
      );
      console.log(`   📱 Using CDP wallet: ${walletInfo.cdpAddress}`);

      // Execute trade using CDP account
      const tradeResult = await walletInfo.cdpAccount.trade(
        amount,
        fromAsset,
        toAsset,
      );

      console.log(`   ✅ Trade executed successfully`);
      console.log(
        `   🔗 Transaction Hash: ${tradeResult.getTransactionHash()}`,
      );
      console.log(`   📊 Trade ID: ${tradeResult.getId()}`);

      // Wait for trade completion
      console.log(`   ⏳ Waiting for trade completion...`);
      await tradeResult.wait();

      console.log(`   🎉 Trade completed successfully!`);

      return {
        success: true,
        transactionHash: tradeResult.getTransactionHash(),
        tradeId: tradeResult.getId(),
        fromAsset,
        toAsset,
        amount,
        status: "completed",
      };
    } catch (error) {
      console.error(`   ❌ CDP trade failed: ${error.message}`);
      return {
        success: false,
        error: error.message,
        fromAsset,
        toAsset,
        amount,
        status: "failed",
      };
    }
  }

  /**
   * Validate environment variables
   */
  validateEnvironment() {
    const required = [
      "CDP_API_KEY_ID",
      "CDP_API_KEY_SECRET",
      "CDP_WALLET_SECRET",
    ];

    const missing = required.filter((key) => !process.env[key]);

    if (missing.length > 0) {
      throw new Error(
        `Missing required environment variables: ${missing.join(", ")}`,
      );
    }

    console.log("✅ All required CDP environment variables are set");
    return true;
  }

  /**
   * Generate CDP-compatible account name from user ID
   * CDP requires: alphanumeric characters and hyphens, 2-36 characters long
   * @param {string} userId - User ID (UUID format)
   * @returns {string} CDP-compatible account name
   */
  generateCdpAccountName(userId) {
    // Remove hyphens and take first 28 characters to ensure we stay under 36 char limit
    // with "user-" prefix (5 chars) + 28 chars = 33 chars total
    const cleanId = userId.replace(/-/g, "").substring(0, 28);
    // Add prefix to ensure it's descriptive and meets minimum length
    return `user-${cleanId}`;
  }
}

// Export singleton instance
export default new CdpWalletService();
