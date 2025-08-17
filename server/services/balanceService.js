import { ethers } from "ethers";
import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";

import pool from "../db/index.js";
import { logger } from "../lib/cloudwatch-logger.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// USDC ABI - minimal interface for balance queries
const USDC_ABI = [
  "function balanceOf(address account) external view returns (uint256)",
  "function decimals() external view returns (uint8)",
  "function symbol() external view returns (string)",
];

/**
 * Balance Management Service
 * Handles USDC balance checking, caching, and aggregation across all supported chains
 */
class BalanceService {
  constructor() {
    this.supportedChains = [];
    this.providers = new Map();
    this.usdcContracts = new Map();
    this.initialized = false;
  }

  /**
   * Initialize the service by loading chain configurations and setting up providers
   */
  async initialize() {
    try {
      // Load supported chains configuration
      const chainsPath = path.join(
        __dirname,
        "../constants/supportedChains.json",
      );
      const chainsData = await fs.readFile(chainsPath, "utf-8");
      const config = JSON.parse(chainsData);
      this.supportedChains = config.supportedChains;

      // Initialize RPC providers and USDC contracts for each chain
      for (const chain of this.supportedChains) {
        const rpcUrl = process.env[chain.rpcUrl];
        if (!rpcUrl) {
          logger.warn(`RPC URL not configured for ${chain.name}`, {
            component: "BalanceService",
            chain: chain.name,
            envVar: chain.rpcUrl,
          });
          continue;
        }

        try {
          const provider = new ethers.JsonRpcProvider(rpcUrl);
          this.providers.set(chain.chainId, provider);

          const usdcContract = new ethers.Contract(
            chain.usdcAddress,
            USDC_ABI,
            provider,
          );
          this.usdcContracts.set(chain.chainId, usdcContract);

          logger.info(`Initialized provider for ${chain.name}`, {
            component: "BalanceService",
            chainId: chain.chainId,
            usdcAddress: chain.usdcAddress,
          });
        } catch (error) {
          logger.error(`Failed to initialize provider for ${chain.name}`, {
            error: error.message,
            component: "BalanceService",
            chainId: chain.chainId,
          });
        }
      }

      this.initialized = true;
      logger.info("BalanceService initialized successfully", {
        component: "BalanceService",
        supportedChains: this.supportedChains.length,
        providersInitialized: this.providers.size,
      });
    } catch (error) {
      logger.error("Failed to initialize BalanceService", {
        error: error.message,
        component: "BalanceService",
      });
      throw error;
    }
  }

  /**
   * Ensure service is initialized before operations
   */
  async ensureInitialized() {
    if (!this.initialized) {
      await this.initialize();
    }
  }

  /**
   * Get USDC balance for a specific address on a specific chain
   */
  async getUSDCBalance(userAddress, chainId, retries = 2) {
    await this.ensureInitialized();

    if (!ethers.isAddress(userAddress)) {
      throw new Error("Invalid user address");
    }

    const contract = this.usdcContracts.get(chainId);
    if (!contract) {
      throw new Error(`Chain ${chainId} not supported or not initialized`);
    }

    let lastError;
    
    // Retry logic for better reliability
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        // Add small delay for subsequent attempts
        if (attempt > 0) {
          await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
        }
        
        const balance = await contract.balanceOf(userAddress);
        const decimals = 6; // USDC has 6 decimals on all chains

        // Convert to human-readable format
        const formattedBalance = ethers.formatUnits(balance, decimals);

        logger.debug("Retrieved USDC balance", {
          component: "BalanceService",
          userAddress,
          chainId,
          balance: formattedBalance,
          attempt: attempt + 1,
        });

        return {
          raw: balance.toString(),
          formatted: formattedBalance,
          decimals,
          chainId,
        };
      } catch (error) {
        lastError = error;
        logger.warn(`Balance fetch attempt ${attempt + 1} failed for chain ${chainId}`, {
          error: error.message,
          component: "BalanceService",
          userAddress,
          chainId,
          attempt: attempt + 1,
        });
        
        // Don't retry for the last attempt
        if (attempt === retries) {
          break;
        }
      }
    }

    logger.error("Failed to get USDC balance after all retries", {
      error: lastError.message,
      component: "BalanceService",
      userAddress,
      chainId,
      retries: retries + 1,
    });
    
    throw lastError;
  }

  /**
   * Get USDC balances across all supported chains
   */
  async getAllChainBalances(userAddress) {
    await this.ensureInitialized();

    if (!ethers.isAddress(userAddress)) {
      throw new Error("Invalid user address");
    }

    // Fetch fresh balances from all chains in parallel
    const balancePromises = Array.from(this.usdcContracts.keys()).map(
      async (chainId) => {
        try {
          const balance = await this.getUSDCBalance(userAddress, chainId);
          const chain = this.supportedChains.find((c) => c.chainId === chainId);

          return {
            chainId,
            chainName: chain?.name || "Unknown",
            chainKey: chain?.key || "unknown",
            balance: balance.formatted,
            raw: balance.raw,
            decimals: balance.decimals,
          };
        } catch (error) {
          logger.warn(`Failed to fetch balance for chain ${chainId}`, {
            chainId,
            error: error.message,
            component: "BalanceService",
          });

          return {
            chainId,
            chainName:
              this.supportedChains.find((c) => c.chainId === chainId)?.name ||
              "Unknown",
            chainKey:
              this.supportedChains.find((c) => c.chainId === chainId)?.key ||
              "unknown",
            balance: "0",
            raw: "0",
            decimals: 6,
            error: error.message,
          };
        }
      },
    );

    const balances = await Promise.all(balancePromises);

    return balances;
  }

  /**
   * Get total USDC balance across all chains
   */
  async getTotalUSDCBalance(userAddress) {
    const balances = await this.getAllChainBalances(userAddress);

    const totalBalance = balances.reduce((sum, chain) => {
      return sum + parseFloat(chain.balance || "0");
    }, 0);

    const formattedTotal = totalBalance.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 6,
    });

    return {
      total: totalBalance,
      formatted: `$${formattedTotal}`,
      balances,
    };
  }

  /**
   * Find chain with highest USDC balance that meets minimum requirement
   */
  async findOptimalSourceChain(userAddress, requiredAmount) {
    const balances = await this.getAllChainBalances(userAddress);

    // Filter chains with sufficient balance
    const viableChains = balances
      .filter(
        (chain) => parseFloat(chain.balance) >= requiredAmount && !chain.error,
      )
      .sort((a, b) => parseFloat(b.balance) - parseFloat(a.balance));

    if (viableChains.length === 0) {
      return null;
    }

    const optimalChain = viableChains[0];

    logger.info("Found optimal source chain", {
      component: "BalanceService",
      userAddress,
      requiredAmount,
      optimalChain: optimalChain.chainName,
      availableBalance: optimalChain.balance,
    });

    return {
      chainId: optimalChain.chainId,
      chainName: optimalChain.chainName,
      chainKey: optimalChain.chainKey,
      balance: optimalChain.balance,
      raw: optimalChain.raw,
    };
  }

  /**
   * Get supported chains information
   */
  getSupportedChains() {
    return this.supportedChains;
  }

  /**
   * Clear balance cache for a user (placeholder for future caching implementation)
   * @param {string} userAddress - User address to clear cache for
   */
  async clearBalanceCache(userAddress) {
    // Currently no caching implemented, but this method exists for compatibility
    // In the future, this would clear any cached balance data for the user
    logger.info("Balance cache clear requested - ensuring fresh data fetch", {
      component: "BalanceService",
      userAddress,
      note: "All subsequent balance queries will fetch fresh data from blockchain",
    });
    
    // Add small delay to ensure any pending requests complete
    await new Promise(resolve => setTimeout(resolve, 100));
    
    return Promise.resolve();
  }

  /**
   * Wait for transaction confirmation on a specific chain
   * @param {string} txHash - Transaction hash to monitor
   * @param {number} chainId - Chain ID to monitor transaction on
   * @param {number} confirmations - Number of confirmations to wait for (default: 1)
   * @param {number} timeout - Timeout in milliseconds (default: 5 minutes)
   * @returns {Promise<Object>} Transaction result with status and details
   */
  async waitForTransactionConfirmation(txHash, chainId, confirmations = 1, timeout = 5 * 60 * 1000) {
    await this.ensureInitialized();
    
    const provider = this.providers.get(chainId);
    if (!provider) {
      throw new Error(`No provider configured for chain ${chainId}`);
    }

    const startTime = Date.now();
    
    logger.info("Waiting for transaction confirmation", {
      component: "BalanceService",
      txHash,
      chainId,
      confirmations,
      timeout,
    });

    try {
      // Poll for transaction receipt
      while (Date.now() - startTime < timeout) {
        try {
          const receipt = await provider.getTransactionReceipt(txHash);
          
          if (receipt) {
            // Check if we have enough confirmations
            const currentBlock = await provider.getBlockNumber();
            const txConfirmations = currentBlock - receipt.blockNumber + 1;
            
            if (txConfirmations >= confirmations) {
              const result = {
                status: receipt.status === 1 ? 'success' : 'failed',
                transactionHash: txHash,
                blockNumber: receipt.blockNumber,
                blockHash: receipt.blockHash,
                gasUsed: receipt.gasUsed?.toString(),
                confirmations: txConfirmations,
                reason: receipt.status === 1 ? null : 'Transaction reverted',
              };
              
              logger.info("Transaction confirmed", {
                component: "BalanceService",
                ...result,
              });
              
              return result;
            }
          }
          
          // Wait before next poll
          await new Promise(resolve => setTimeout(resolve, 10000)); // 10 seconds
        } catch (pollError) {
          logger.warn("Error polling for transaction", {
            component: "BalanceService",
            txHash,
            chainId,
            error: pollError.message,
          });
          
          // Wait before retry
          await new Promise(resolve => setTimeout(resolve, 15000)); // 15 seconds
        }
      }
      
      // Timeout reached
      logger.warn("Transaction confirmation timeout", {
        component: "BalanceService",
        txHash,
        chainId,
        timeout,
      });
      
      return {
        status: 'timeout',
        transactionHash: txHash,
        reason: 'Confirmation timeout reached',
      };
      
    } catch (error) {
      logger.error("Failed to wait for transaction confirmation", {
        error: error.message,
        component: "BalanceService",
        txHash,
        chainId,
      });
      
      return {
        status: 'error',
        transactionHash: txHash,
        reason: error.message,
      };
    }
  }

  /**
   * Check if service is ready for operations
   */
  isReady() {
    return this.initialized && this.providers.size > 0;
  }
}

// Create singleton instance
const balanceService = new BalanceService();

export default balanceService;
export { BalanceService };
