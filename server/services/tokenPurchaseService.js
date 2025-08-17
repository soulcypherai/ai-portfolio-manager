import { v4 as uuidv4 } from "uuid";
import { formatUnits, parseUnits } from "viem";

import pool from "../db/index.js";
import { logger } from "../lib/cloudwatch-logger.js";
import enhancedLifiClient from "../lib/lifiClient.js";
import balanceService from "./balanceService.js";
import bridgeService from "./bridgeService.js";
import cdpWalletService from "./cdpWalletService.js";
import stargateService from "./stargateService.js";
import StargateServiceV2 from "./stargateServiceV2.js";
import transactionHistoryService from "./transactionHistoryService.js";

/**
 * Dynamic chain configuration for multi-chain operations
 */
const CHAIN_CONFIGS = {
  1: { name: "Ethereum", usdcAddress: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", blockExplorer: "https://etherscan.io" },
  42161: { name: "Arbitrum", usdcAddress: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", blockExplorer: "https://arbiscan.io" },
  10: { name: "Optimism", usdcAddress: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", blockExplorer: "https://optimistic.etherscan.io" },
  8453: { name: "Base", usdcAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", blockExplorer: "https://basescan.org" },
  43114: { name: "Avalanche", usdcAddress: "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E", blockExplorer: "https://snowtrace.io" },
  137: { name: "Polygon", usdcAddress: "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174", blockExplorer: "https://polygonscan.com" }
};

/**
 * Token Purchase Service - Phase 4B Enhanced
 * Handles token purchasing with cross-chain bridging capabilities
 * Supports same-chain and cross-chain purchase strategies
 */
class TokenPurchaseService {
  constructor() {
    this.initialized = false;
    this.stargateServiceV2 = new StargateServiceV2();
  }

  /**
   * Initialize the service
   */
  async initialize() {
    try {
      await enhancedLifiClient.ensureInitialized();
      await balanceService.ensureInitialized();
      await cdpWalletService.initialize();
      await stargateService.initialize();
      await this.stargateServiceV2.initialize();
      await bridgeService.initialize();

      this.initialized = true;
      logger.info("TokenPurchaseService initialized successfully", {
        component: "TokenPurchaseService",
      });
    } catch (error) {
      logger.error("Failed to initialize TokenPurchaseService", {
        error: error.message,
        component: "TokenPurchaseService",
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
   * Get a purchase quote for a token
   */
  async getPurchaseQuote(tokenAddress, chainId, usdcAmount, userAddress) {
    await this.ensureInitialized();

    try {
      const supportedChains = balanceService.getSupportedChains();
      const chain = supportedChains.find((c) => c.chainId === chainId);

      if (!chain) {
        throw new Error(`Chain ${chainId} is not supported`);
      }

      // Validate user has sufficient balance
      const balance = await balanceService.getUSDCBalance(userAddress, chainId);
      const usdcAmountFloat = parseFloat(usdcAmount);
      const availableBalance = parseFloat(balance.formatted);

      if (availableBalance < usdcAmountFloat) {
        return {
          success: false,
          error: "Insufficient USDC balance",
          required: usdcAmountFloat,
          available: availableBalance,
          chainId,
        };
      }

      // Convert USDC amount to wei (6 decimals for USDC)
      const usdcAmountWei = (usdcAmountFloat * Math.pow(10, 6)).toString();

      // Get quote from enhanced LiFi client
      const quote = await enhancedLifiClient.getQuote({
        fromChainId: chainId,
        toChainId: chainId, // Same chain purchase only in Phase 4A
        fromTokenAddress: chain.usdcAddress,
        toTokenAddress: tokenAddress,
        fromAmount: usdcAmountWei,
        fromAddress: userAddress, // Required for LiFi SDK
      });

      if (!quote.success) {
        return {
          success: false,
          error: quote.error,
          chainId,
        };
      }

      const outputAmount = quote.data.outputAmount;
      const gasEstimate = quote.data.gasEstimate;
      const executionTime = quote.data.executionTime;
      const priceImpact = quote.data.priceImpact;

      return {
        success: true,
        data: {
          inputAmount: usdcAmount,
          outputAmount,
          gasEstimate,
          executionTime,
          priceImpact,
          slippage: quote.data.slippage,
          route: quote.data.route,
          chainId,
          tokenAddress,
          userBalance: availableBalance,
        },
      };
    } catch (error) {
      logger.error("Failed to get purchase quote", {
        error: error.message,
        component: "TokenPurchaseService",
        tokenAddress,
        chainId,
        usdcAmount,
        userAddress,
      });

      return {
        success: false,
        error: error.message,
        chainId,
      };
    }
  }

  /**
   * Execute token purchase (Phase 4A - same chain swap only)
   */
  async executeTokenPurchase(
    tokenAddress,
    chainId,
    usdcAmount,
    userAddress,
    options = {},
  ) {
    await this.ensureInitialized();

    const client = await pool.connect();
    let transactionRecord = null;

    try {
      // Extract userId from options or try to derive it
      const userId = options.userId;
      if (!userId) {
        throw new Error("User ID is required for CDP wallet execution");
      }

      logger.info("Starting token purchase execution with CDP wallet", {
        component: "TokenPurchaseService",
        tokenAddress,
        chainId,
        usdcAmount,
        userAddress,
        userId,
      });

      // Step 1: Validate purchase viability
      const viability = await this.validatePurchaseViability(
        tokenAddress,
        chainId,
        usdcAmount,
        userAddress,
      );

      if (!viability.viable) {
        return {
          success: false,
          error: viability.reason,
          strategy: viability.strategy,
        };
      }

      // Step 2: Get fresh quote
      const quote = await this.getPurchaseQuote(
        tokenAddress,
        chainId,
        usdcAmount,
        userAddress,
      );

      if (!quote.success) {
        return {
          success: false,
          error: "Failed to get purchase quote",
          details: quote.error,
        };
      }

      // Step 3: Record transaction in database
      await client.query("BEGIN");

      const insertResult = await client.query(
        `
        INSERT INTO "TransactionHistory" (
          user_address, transaction_type, token_address, token_chain_id,
          input_amount, source_chain_id, destination_chain_id,
          status, quote_data
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        RETURNING id
      `,
        [
          userAddress.toLowerCase(),
          "purchase",
          tokenAddress.toLowerCase(),
          chainId,
          usdcAmount,
          chainId,
          chainId,
          "pending",
          JSON.stringify(quote.data),
        ],
      );

      transactionRecord = insertResult.rows[0];
      await client.query("COMMIT");

      logger.info("Transaction recorded in database", {
        component: "TokenPurchaseService",
        transactionId: transactionRecord.id,
        userAddress,
        tokenAddress,
      });

      // Step 4: Execute swap using enhanced LiFi client with CDP wallet
      const lifiRoute = quote.data.route;

      logger.info("Executing LiFi route with CDP wallet", {
        component: "TokenPurchaseService",
        transactionId: transactionRecord.id,
        routeId: lifiRoute.id,
        userId,
      });

      // Execute the route using enhanced client with CDP wallet integration
      const executionResult = await enhancedLifiClient.executeRoute(
        lifiRoute,
        userId,
        (update) => {
          logger.debug("LiFi execution update", {
            component: "TokenPurchaseService",
            transactionId: transactionRecord.id,
            userId,
            update,
          });
        },
      );

      if (!executionResult.success) {
        throw new Error(`Route execution failed: ${executionResult.error}`);
      }

      logger.info("LiFi route execution completed with CDP wallet", {
        component: "TokenPurchaseService",
        transactionId: transactionRecord.id,
        userId,
        executionResult: executionResult.result,
      });

      // Step 5: Update transaction status
      const txHash = executionResult.transactionHash;

      // Convert output amount from wei to proper decimal units
      // ETH has 18 decimals, so divide by 10^18
      let outputAmountDecimal;
      try {
        if (tokenAddress === "0x0000000000000000000000000000000000000000") {
          // ETH - convert from wei to ETH (18 decimals)
          outputAmountDecimal = (
            parseFloat(quote.data.outputAmount) / Math.pow(10, 18)
          ).toString();
        } else {
          // For other tokens, assume 18 decimals for now
          outputAmountDecimal = (
            parseFloat(quote.data.outputAmount) / Math.pow(10, 18)
          ).toString();
        }
      } catch (conversionError) {
        logger.warn("Failed to convert output amount, storing as string", {
          component: "TokenPurchaseService",
          transactionId: transactionRecord.id,
          originalAmount: quote.data.outputAmount,
          error: conversionError.message,
        });
        outputAmountDecimal = "0"; // Fallback to 0 if conversion fails
      }

      await pool.query(
        `
        UPDATE "TransactionHistory" 
        SET status = $1, source_tx_hash = $2, completed_at = NOW(), 
            output_amount = $3, updated_at = NOW()
        WHERE id = $4
      `,
        ["completed", txHash, outputAmountDecimal, transactionRecord.id],
      );

      // Step 6: Clear user balance cache to force refresh
      await balanceService.clearBalanceCache(userAddress);

      logger.info("Token purchase completed successfully", {
        component: "TokenPurchaseService",
        transactionId: transactionRecord.id,
        txHash,
        userAddress,
        tokenAddress,
        inputAmount: usdcAmount,
        outputAmount: outputAmountDecimal,
        outputAmountWei: quote.data.outputAmount,
      });

      return {
        success: true,
        transactionId: transactionRecord.id,
        txHash,
        inputAmount: usdcAmount,
        outputAmount: outputAmountDecimal,
        outputAmountWei: quote.data.outputAmount,
        gasEstimate: quote.data.gasEstimate,
        executionTime: quote.data.executionTime,
        route: executionResult,
      };
    } catch (error) {
      // Rollback database transaction if still active
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        // Ignore rollback errors
      }

      // Update transaction status to failed if record exists
      if (transactionRecord) {
        try {
          await pool.query(
            `
            UPDATE "TransactionHistory" 
            SET status = $1, error_message = $2, updated_at = NOW()
            WHERE id = $3
          `,
            ["failed", error.message, transactionRecord.id],
          );
        } catch (updateError) {
          logger.error("Failed to update transaction status", {
            error: updateError.message,
            transactionId: transactionRecord.id,
          });
        }
      }

      logger.error("Token purchase execution failed", {
        error: error.message,
        component: "TokenPurchaseService",
        transactionId: transactionRecord?.id,
        tokenAddress,
        chainId,
        usdcAmount,
        userAddress,
      });

      return {
        success: false,
        error: error.message,
        transactionId: transactionRecord?.id,
      };
    } finally {
      client.release();
    }
  }

  /**
   * Validate if a purchase is viable (Phase 4A - same chain only)
   */
  async validatePurchaseViability(
    tokenAddress,
    chainId,
    usdcAmount,
    userAddress,
  ) {
    await this.ensureInitialized();

    try {
      // Check if chain is supported
      const supportedChains = balanceService.getSupportedChains();
      const chain = supportedChains.find((c) => c.chainId === chainId);

      if (!chain) {
        return {
          viable: false,
          reason: `Chain ${chainId} is not supported`,
          strategy: "UNSUPPORTED_CHAIN",
        };
      }

      // Check user balance on the same chain
      const balance = await balanceService.getUSDCBalance(userAddress, chainId);
      const usdcAmountFloat = parseFloat(usdcAmount);
      const availableBalance = parseFloat(balance.formatted);

      if (availableBalance >= usdcAmountFloat) {
        // Same-chain purchase is possible
        return {
          viable: true,
          strategy: "SAME_CHAIN_PURCHASE",
          sourceChain: chainId,
          targetChain: chainId,
          bridgeRequired: false,
          availableBalance,
          requiredAmount: usdcAmountFloat,
        };
      }

      // Check if user has sufficient balance across other chains for cross-chain purchase
      const optimalSourceChain = await balanceService.findOptimalSourceChain(
        userAddress,
        usdcAmountFloat,
      );

      if (optimalSourceChain) {
        return {
          viable: true,
          reason: "Cross-chain purchase available",
          strategy: "CROSS_CHAIN_PURCHASE",
          sourceChain: optimalSourceChain,
          targetChain: chainId,
          bridgeRequired: true,
          totalAvailable: optimalSourceChain.balance,
          requiredAmount: usdcAmountFloat,
        };
      }

      // Check total balance for insufficient funds message
      const totalBalance =
        await balanceService.getTotalUSDCBalance(userAddress);

      return {
        viable: false,
        reason: "Insufficient USDC balance across all chains",
        strategy: "INSUFFICIENT_BALANCE",
        totalAvailable: totalBalance.total,
        requiredAmount: usdcAmountFloat,
      };
    } catch (error) {
      logger.error("Failed to validate purchase viability", {
        error: error.message,
        component: "TokenPurchaseService",
        tokenAddress,
        chainId,
        usdcAmount,
        userAddress,
      });

      return {
        viable: false,
        reason: error.message,
        strategy: "VALIDATION_ERROR",
      };
    }
  }

  /**
   * Determine optimal purchase strategy for a token
   * Implements the multi-chain logic from Phase 4B PRD
   */
  async determinePurchaseStrategy(token, usdcAmount, userAddress) {
    try {
      const tokenChainId = parseInt(token.chain_id);
      const usdcAmountFloat = parseFloat(usdcAmount);

      logger.info("Determining purchase strategy", {
        component: "TokenPurchaseService",
        tokenAddr: token.address,
        tokenSymbol: token.symbol,
        tokenChainId: tokenChainId,
        purchaseAmount: usdcAmountFloat,
        walletAddress: userAddress,
      });

      // Get user balances across all chains
      const userBalances =
        await balanceService.getAllChainBalances(userAddress);

      // Strategy 1: Same-chain purchase (preferred)
      const sameChainBalance = userBalances.find(
        (b) => b.chainId === tokenChainId,
      );
      if (
        sameChainBalance &&
        parseFloat(sameChainBalance.balance) >= usdcAmountFloat
      ) {
        logger.info("Same-chain purchase strategy selected", {
          component: "TokenPurchaseService",
          chainId: tokenChainId,
          availableBalance: sameChainBalance.balance,
        });

        return {
          strategy: "SAME_CHAIN_PURCHASE",
          viable: true,
          sourceChain: tokenChainId,
          targetChain: tokenChainId,
          bridgeRequired: false,
          estimatedTime: 30, // seconds for swap only
          availableBalance: parseFloat(sameChainBalance.balance),
          requiredAmount: usdcAmountFloat,
        };
      }

      // Strategy 2: Cross-chain purchase
      const optimalSourceChain = await balanceService.findOptimalSourceChain(
        userAddress,
        usdcAmountFloat,
      );

      if (optimalSourceChain) {
        // Get bridge quote for cost and time estimation
        const bridgeQuote = await this.stargateServiceV2.getBridgeQuote(
          optimalSourceChain.chainId,
          tokenChainId,
          parseUnits(usdcAmountFloat.toString(), 6).toString(),
          userAddress,
        );

        logger.info("Cross-chain purchase strategy selected", {
          component: "TokenPurchaseService",
          sourceChain: optimalSourceChain.chainId,
          targetChain: tokenChainId,
          bridgeEstimatedTime: bridgeQuote.estimatedTime,
        });

        return {
          strategy: "CROSS_CHAIN_PURCHASE",
          viable: true,
          sourceChain: optimalSourceChain.chainId,
          targetChain: tokenChainId,
          bridgeRequired: true,
          bridgeQuote,
          estimatedTime: (bridgeQuote.estimatedTime || 300) + 60, // Bridge + swap time
          availableBalance: optimalSourceChain.balance,
          requiredAmount: usdcAmountFloat,
        };
      }

      // Strategy 2.5: Multi-chain consolidation purchase
      // Check if total balance across chains is sufficient for consolidation
      const totalBalance =
        await balanceService.getTotalUSDCBalance(userAddress);
      
      if (totalBalance.total >= usdcAmountFloat) {
        // Find the best target chain for consolidation (prefer the token's native chain)
        const targetChainBalance = userBalances.find(b => b.chainId === tokenChainId);
        const targetChainAmount = targetChainBalance ? parseFloat(targetChainBalance.balance) : 0;
        
        // Calculate how much we need to bridge to the target chain
        const amountToBridge = usdcAmountFloat - targetChainAmount;
        
        if (amountToBridge > 0) {
          // Find source chains that can cover the bridge amount
          const sourceChains = userBalances
            .filter(chain => chain.chainId !== tokenChainId && parseFloat(chain.balance) > 0)
            .sort((a, b) => parseFloat(b.balance) - parseFloat(a.balance));
          
          let remainingAmount = amountToBridge;
          const consolidationSources = [];
          
          for (const sourceChain of sourceChains) {
            const availableAmount = parseFloat(sourceChain.balance);
            if (remainingAmount <= 0) break;
            
            // Add 10% buffer to bridge amount for fees and slippage
            const baseBridgeAmount = Math.min(availableAmount, remainingAmount);
            const bufferedBridgeAmount = Math.min(availableAmount, baseBridgeAmount * 1.1);
            
            consolidationSources.push({
              chainId: sourceChain.chainId,
              chainName: sourceChain.chainName,
              bridgeAmount: bufferedBridgeAmount
            });
            remainingAmount -= baseBridgeAmount; // Use base amount for strategy calculation
          }
          
          if (remainingAmount <= 0.001) { // Allow for small rounding differences
            logger.info("Multi-chain consolidation strategy selected", {
              component: "TokenPurchaseService",
              targetChain: tokenChainId,
              consolidationSources,
              totalRequired: usdcAmountFloat,
              targetChainExisting: targetChainAmount
            });

            return {
              strategy: "MULTI_CHAIN_CONSOLIDATION",
              viable: true,
              sourceChains: consolidationSources,
              targetChain: tokenChainId,
              bridgeRequired: true,
              estimatedTime: consolidationSources.length * 300 + 60, // Multiple bridges + swap time
              availableBalance: totalBalance.total,
              requiredAmount: usdcAmountFloat,
              consolidationPlan: {
                targetChainExisting: targetChainAmount,
                amountToBridge: amountToBridge,
                sources: consolidationSources
              }
            };
          }
        }
      }

      // Strategy 3: Insufficient balance

      logger.warn("Insufficient balance for purchase", {
        component: "TokenPurchaseService",
        totalAvailable: totalBalance.total,
        required: usdcAmountFloat,
      });

      return {
        strategy: "INSUFFICIENT_BALANCE",
        viable: false,
        totalAvailable: totalBalance.total,
        required: usdcAmountFloat,
        bridgeRequired: false,
      };
    } catch (error) {
      logger.error("Failed to determine purchase strategy", {
        component: "TokenPurchaseService",
        error: error.message,
        tokenAddress: token.address,
        userAddress,
      });
      throw error;
    }
  }

  /**
   * Get user transaction history
   */
  async getUserTransactionHistory(userAddress, options = {}) {
    await this.ensureInitialized();

    const { limit = 50, offset = 0, status = null, chainId = null } = options;

    try {
      let query = `
        SELECT 
          id, user_address, transaction_type, token_address, token_symbol, token_name,
          token_chain_id, input_amount, output_amount, source_chain_id, destination_chain_id,
          source_tx_hash, bridge_tx_hash, destination_tx_hash, status,
          initiated_at, completed_at, bridge_fee, swap_fee, gas_fee, total_fee,
          quote_data, error_message, created_at, updated_at
        FROM "TransactionHistory"
        WHERE user_address = $1
      `;

      const params = [userAddress.toLowerCase()];
      let paramCount = 1;

      // Add status filter
      if (status) {
        query += ` AND status = $${++paramCount}`;
        params.push(status);
      }

      // Add chain filter
      if (chainId) {
        query += ` AND token_chain_id = $${++paramCount}`;
        params.push(chainId);
      }

      // Add ordering and pagination
      query += ` ORDER BY created_at DESC LIMIT $${++paramCount} OFFSET $${++paramCount}`;
      params.push(limit);
      params.push(offset);

      logger.debug("Executing transaction history query", {
        component: "TokenPurchaseService",
        userAddress,
        query,
        params,
        limit,
        offset,
      });

      const result = await pool.query(query, params);

      logger.debug("Retrieved transaction history", {
        component: "TokenPurchaseService",
        userAddress,
        transactionCount: result.rows.length,
        limit,
        offset,
      });

      return result.rows.map((row) => ({
        id: row.id,
        userAddress: row.user_address,
        transactionType: row.transaction_type,
        tokenAddress: row.token_address,
        tokenSymbol: row.token_symbol,
        tokenName: row.token_name,
        tokenChainId: row.token_chain_id,
        inputAmount: row.input_amount,
        outputAmount: row.output_amount,
        sourceChainId: row.source_chain_id,
        destinationChainId: row.destination_chain_id,
        sourceTxHash: row.source_tx_hash,
        bridgeTxHash: row.bridge_tx_hash,
        destinationTxHash: row.destination_tx_hash,
        status: row.status,
        initiatedAt: row.initiated_at,
        completedAt: row.completed_at,
        bridgeFee: row.bridge_fee,
        swapFee: row.swap_fee,
        gasFee: row.gas_fee,
        totalFee: row.total_fee,
        quoteData: row.quote_data,
        errorMessage: row.error_message,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }));
    } catch (error) {
      logger.error("Failed to get transaction history", {
        error: error.message,
        component: "TokenPurchaseService",
        userAddress,
        options,
      });
      throw error;
    }
  }

  /**
   * Get specific transaction details
   */
  async getTransactionDetails(transactionId, userAddress = null) {
    await this.ensureInitialized();

    try {
      let query = `
        SELECT 
          id, user_address, transaction_type, token_address, token_symbol, token_name,
          token_chain_id, input_amount, output_amount, source_chain_id, destination_chain_id,
          source_tx_hash, bridge_tx_hash, destination_tx_hash, status,
          initiated_at, completed_at, bridge_fee, swap_fee, gas_fee, total_fee,
          quote_data, error_message, created_at, updated_at
        FROM "TransactionHistory"
        WHERE id = $1
      `;

      const params = [transactionId];

      // Add user address filter for security
      if (userAddress) {
        query += ` AND user_address = $2`;
        params.push(userAddress.toLowerCase());
      }

      const result = await pool.query(query, params);

      if (result.rows.length === 0) {
        return null;
      }

      const row = result.rows[0];

      logger.debug("Retrieved transaction details", {
        component: "TokenPurchaseService",
        transactionId,
        userAddress: userAddress || "any",
        status: row.status,
      });

      return {
        id: row.id,
        userAddress: row.user_address,
        transactionType: row.transaction_type,
        tokenAddress: row.token_address,
        tokenSymbol: row.token_symbol,
        tokenName: row.token_name,
        tokenChainId: row.token_chain_id,
        inputAmount: row.input_amount,
        outputAmount: row.output_amount,
        sourceChainId: row.source_chain_id,
        destinationChainId: row.destination_chain_id,
        sourceTxHash: row.source_tx_hash,
        bridgeTxHash: row.bridge_tx_hash,
        destinationTxHash: row.destination_tx_hash,
        status: row.status,
        initiatedAt: row.initiated_at,
        completedAt: row.completed_at,
        bridgeFee: row.bridge_fee,
        swapFee: row.swap_fee,
        gasFee: row.gas_fee,
        totalFee: row.total_fee,
        quoteData: row.quote_data,
        errorMessage: row.error_message,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    } catch (error) {
      logger.error("Failed to get transaction details", {
        error: error.message,
        component: "TokenPurchaseService",
        transactionId,
        userAddress,
      });
      throw error;
    }
  }

  /**
   * Record transaction in database
   */
  async recordTransaction(transactionData) {
    try {
      const {
        userAddress,
        transactionType,
        tokenAddress,
        tokenSymbol,
        tokenName,
        tokenChainId,
        inputAmount,
        outputAmount,
        sourceChainId,
        destinationChainId,
        quoteData,
        status = "pending",
      } = transactionData;

      const result = await pool.query(
        `
        INSERT INTO "TransactionHistory" (
          user_address, transaction_type, token_address, token_symbol, token_name,
          token_chain_id, input_amount, output_amount, source_chain_id,
          destination_chain_id, quote_data, status
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
        RETURNING id
      `,
        [
          userAddress.toLowerCase(),
          transactionType,
          tokenAddress,
          tokenSymbol,
          tokenName,
          tokenChainId,
          inputAmount,
          outputAmount,
          sourceChainId,
          destinationChainId,
          JSON.stringify(quoteData),
          status,
        ],
      );

      const transactionId = result.rows[0].id;

      logger.info("Transaction recorded", {
        component: "TokenPurchaseService",
        transactionId,
        userAddress,
        transactionType,
        tokenSymbol,
        status,
      });

      return transactionId;
    } catch (error) {
      logger.error("Failed to record transaction", {
        error: error.message,
        component: "TokenPurchaseService",
        transactionData,
      });
      throw error;
    }
  }

  /**
   * Update transaction status
   */
  async updateTransactionStatus(transactionId, status, additionalData = {}) {
    try {
      const updateFields = [];
      const values = [transactionId, status];
      let valueIndex = 3;

      updateFields.push("status = $2");

      if (additionalData.txHash) {
        updateFields.push(`source_tx_hash = $${valueIndex}`);
        values.push(additionalData.txHash);
        valueIndex++;
      }

      if (additionalData.errorMessage) {
        updateFields.push(`error_message = $${valueIndex}`);
        values.push(additionalData.errorMessage);
        valueIndex++;
      }

      if (status === "completed") {
        updateFields.push(`completed_at = NOW()`);
      }

      const query = `
        UPDATE "TransactionHistory" 
        SET ${updateFields.join(", ")}
        WHERE id = $1
        RETURNING *
      `;

      const result = await pool.query(query, values);

      if (result.rows.length === 0) {
        throw new Error("Transaction not found");
      }

      logger.info("Transaction status updated", {
        component: "TokenPurchaseService",
        transactionId,
        status,
        additionalData,
      });

      return result.rows[0];
    } catch (error) {
      logger.error("Failed to update transaction status", {
        error: error.message,
        component: "TokenPurchaseService",
        transactionId,
        status,
        additionalData,
      });
      throw error;
    }
  }

  /**
   * Get transaction details
   */
  async getTransactionDetails(transactionId) {
    try {
      const result = await pool.query(
        'SELECT * FROM "TransactionHistory" WHERE id = $1',
        [transactionId],
      );

      if (result.rows.length === 0) {
        return null;
      }

      return result.rows[0];
    } catch (error) {
      logger.error("Failed to get transaction details", {
        error: error.message,
        component: "TokenPurchaseService",
        transactionId,
      });
      throw error;
    }
  }

  /**
   * Check if service is ready for operations
   */
  isReady() {
    return this.initialized && lifiClient.isReady() && balanceService.isReady();
  }

  /**
   * Generate transaction ID
   */
  generateTransactionId() {
    return uuidv4();
  }

  /**
   * Find the optimal source chain for a purchase
   */
  async findOptimalSourceChain(userAddress, requiredAmount) {
    try {
      const allBalances = await balanceService.getAllChainBalances(userAddress);
      const usdcAmountFloat = parseFloat(usdcAmount);

      // Strategy 1: Same-chain purchase (preferred)
      const targetChainBalance = parseFloat(
        allBalances.byChain[chainId]?.balance || "0",
      );
      if (targetChainBalance >= usdcAmountFloat) {
        const sameChainQuote = await enhancedLifiClient.getQuote({
          fromChainId: chainId,
          toChainId: chainId,
          fromTokenAddress: allBalances.byChain[chainId].usdcAddress,
          toTokenAddress: tokenAddress,
          fromAmount: (usdcAmountFloat * Math.pow(10, 6)).toString(),
          fromAddress: userAddress,
        });

        return {
          strategy: "SAME_CHAIN_PURCHASE",
          sourceChain: chainId,
          targetChain: chainId,
          bridgeRequired: false,
          estimatedTime: 30, // seconds
          viable: sameChainQuote.success,
          reason: sameChainQuote.success
            ? "Same-chain purchase available"
            : sameChainQuote.error,
          quote: sameChainQuote.success ? sameChainQuote.data : null,
          cost: {
            bridgeFee: 0,
            swapFee: sameChainQuote.success
              ? sameChainQuote.data.gasEstimate
              : 0,
            totalFee: sameChainQuote.success
              ? sameChainQuote.data.gasEstimate
              : 0,
          },
        };
      }

      // Strategy 2: Cross-chain purchase
      const optimalSourceChain = await this.findOptimalSourceChain(
        userAddress,
        usdcAmountFloat,
      );

      if (optimalSourceChain) {
        // Get bridge quote
        const bridgeQuote = await stargateService.getBridgeQuote(
          optimalSourceChain.chainId,
          chainId,
          usdcAmountFloat,
          userAddress,
        );

        if (bridgeQuote.success) {
          // Get swap quote on target chain with bridged amount
          const bridgedAmount = parseFloat(
            formatUnits(BigInt(bridgeQuote.quote.outputAmount), 6),
          );
          const swapQuote = await enhancedLifiClient.getQuote({
            fromChainId: chainId,
            toChainId: chainId,
            fromTokenAddress: allBalances.byChain[chainId].usdcAddress,
            toTokenAddress: tokenAddress,
            fromAmount: bridgeQuote.quote.outputAmount,
            fromAddress: userAddress,
          });

          const totalTime =
            bridgeQuote.quote.estimatedTime + (swapQuote.success ? 60 : 0);
          const bridgeFee = parseFloat(
            formatUnits(BigInt(bridgeQuote.quote.totalFee), 6),
          );
          const swapFee = swapQuote.success
            ? parseFloat(
                formatUnits(BigInt(swapQuote.data.gasEstimate || "0"), 18),
              )
            : 0;

          return {
            strategy: "CROSS_CHAIN_PURCHASE",
            sourceChain: optimalSourceChain.chainId,
            targetChain: chainId,
            bridgeRequired: true,
            estimatedTime: totalTime,
            viable: bridgeQuote.success && swapQuote.success,
            reason:
              bridgeQuote.success && swapQuote.success
                ? "Cross-chain purchase available"
                : "Cross-chain route not viable",
            bridgeQuote: bridgeQuote.quote,
            swapQuote: swapQuote.success ? swapQuote.data : null,
            cost: {
              bridgeFee,
              swapFee,
              totalFee: bridgeFee + swapFee,
            },
          };
        }
      }

      // Strategy 3: Insufficient balance
      const totalAvailable = Object.values(allBalances.byChain).reduce(
        (sum, chain) => {
          return sum + parseFloat(chain.balance || "0");
        },
        0,
      );

      return {
        strategy: "INSUFFICIENT_BALANCE",
        sourceChain: null,
        targetChain: chainId,
        bridgeRequired: false,
        estimatedTime: 0,
        viable: false,
        reason: `Insufficient USDC balance. Required: $${usdcAmountFloat}, Available: $${totalAvailable.toFixed(2)}`,
        totalAvailable,
        required: usdcAmountFloat,
      };
    } catch (error) {
      logger.error("Failed to determine purchase strategy", {
        error: error.message,
        component: "TokenPurchaseService",
        tokenAddress,
        chainId,
        usdcAmount,
        userAddress,
      });

      return {
        strategy: "ERROR",
        sourceChain: null,
        targetChain: chainId,
        bridgeRequired: false,
        estimatedTime: 0,
        viable: false,
        reason: `Error determining strategy: ${error.message}`,
        error: error.message,
      };
    }
  }

  /**
   * Find the optimal source chain for a purchase
   */
  async findOptimalSourceChain(userAddress, requiredAmount) {
    try {
      const allBalances = await balanceService.getAllChainBalances(userAddress);

      // Find chains with sufficient balance
      const viableChains = Object.entries(allBalances.byChain)
        .filter(
          ([chainId, chainData]) =>
            parseFloat(chainData.balance || "0") >= requiredAmount,
        )
        .map(([chainId, chainData]) => ({
          chainId: parseInt(chainId),
          chainName: chainData.chainName,
          balance: parseFloat(chainData.balance || "0"),
          usdcAddress: chainData.usdcAddress,
        }));

      if (viableChains.length === 0) {
        return null;
      }

      // Sort by balance (prefer chain with more balance for better slippage)
      viableChains.sort((a, b) => b.balance - a.balance);

      // Return the chain with highest balance
      return viableChains[0];
    } catch (error) {
      logger.error("Failed to find optimal source chain", {
        error: error.message,
        component: "TokenPurchaseService",
        userAddress,
        requiredAmount,
      });
      return null;
    }
  }

  /**
   * Execute cross-chain token purchase
   * Phase 4B: Bridge + Swap orchestration
   */
  /**
   * Execute cross-chain token purchase (Phase 4B)
   * Uses pre-generated bridge quote and proper CDP wallet integration
   * @param {string} tokenAddress - Target token address 
   * @param {number} targetChainId - Target chain ID where token should be purchased
   * @param {number} sourceChainId - Source chain ID where USDC will be bridged from
   * @param {string|number} usdcAmount - Amount of USDC to use for purchase
   * @param {string} userId - User ID for CDP wallet
   * @param {Function} updateCallback - Progress callback function
   * @param {Object} options - Additional options
   * @param {number} options.slippage - Slippage tolerance (default 0.10 = 10%)
   * @param {number} options.timeout - Bridge timeout in ms (default 10 minutes)
   */
  async executeCrossChainPurchase(
    tokenAddress,
    targetChainId,
    sourceChainId,
    usdcAmount,
    userId,
    updateCallback,
    options = {}
  ) {
    const { slippage = 0.10, timeout = 10 * 60 * 1000 } = options;
    console.log("[DEBUG] executeCrossChainPurchase method entry", {
      tokenAddress,
      targetChainId,
      sourceChainId,
      usdcAmount,
      userId
    });

    await this.ensureInitialized();
    let transactionId = null;

    try {
      // Get CDP wallet with Viem integration
      const walletInfo = await cdpWalletService.getWalletForUser(userId);
      if (!walletInfo) {
        throw new Error(`CDP wallet not found for user ${userId}`);
      }
      const userAddress = walletInfo.viemAddress;

      logger.info("Starting cross-chain token purchase execution", {
        component: "TokenPurchaseService",
        tokenAddress,
        targetChainId,
        sourceChainId,
        usdcAmount,
        userId,
        userAddress,
      });

      if (updateCallback) {
        updateCallback({
          step: "preparing",
          message: "Preparing cross-chain purchase...",
          progress: 5,
        });
      }

      // Step 1: Generate bridge quote using Stargate V2
      console.log("[DEBUG] Getting bridge quote from Stargate V2...");
      const stargateServiceV2 = new (await import("../services/stargateServiceV2.js")).default();
      await stargateServiceV2.initialize();

      const bridgeQuote = await stargateServiceV2.getBridgeQuote(
        sourceChainId,
        targetChainId,
        usdcAmount.toString(),
        userAddress
      );

      if (!bridgeQuote.success) {
        throw new Error(`Bridge quote failed: ${bridgeQuote.error}`);
      }

      console.log("[DEBUG] Bridge quote received successfully");

      // Step 2: Create transaction record for bridge
      if (updateCallback) {
        updateCallback({
          step: "recording",
          message: "Creating transaction record...",
          progress: 10,
        });
      }

      const sourceChainConfig = CHAIN_CONFIGS[sourceChainId] || { name: `Chain ${sourceChainId}`, usdcAddress: null };
      const targetChainConfig = CHAIN_CONFIGS[targetChainId] || { name: `Chain ${targetChainId}`, usdcAddress: null };

      transactionId = await transactionHistoryService.createTransaction({
        userId: userId,
        userAddress: userAddress,
        transactionType: 'cross_chain_purchase',
        tokenAddress: tokenAddress,
        tokenSymbol: tokenAddress === "0x0000000000000000000000000000000000000000" ? "ETH" : "Unknown",
        tokenName: tokenAddress === "0x0000000000000000000000000000000000000000" ? "Ethereum" : "Unknown Token",
        tokenChainId: targetChainId,
        inputAmount: usdcAmount.toString(),
        sourceChainId: sourceChainId,
        destinationChainId: targetChainId,
        quoteData: {
          fromChain: sourceChainConfig?.name || `Chain ${sourceChainId}`,
          toChain: targetChainConfig?.name || `Chain ${targetChainId}`,
          inputAmount: bridgeQuote.quote.inputAmount,
          outputAmount: bridgeQuote.quote.outputAmount,
          bridgeFee: bridgeQuote.quote.bridgeFee,
          estimatedTime: bridgeQuote.quote.estimatedTime,
          routeType: bridgeQuote.quote.routeType,
          tool: 'Stargate V2 + LiFi',
          slippage: slippage
        }
      });

      console.log(`[DEBUG] Transaction record created: ID ${transactionId}`);

      // Step 3: Execute bridge transaction
      if (updateCallback) {
        updateCallback({
          step: "bridging",
          message: `Bridging ${usdcAmount} USDC from ${sourceChainConfig?.name} to ${targetChainConfig?.name}`,
          progress: 25,
        });
      }

      console.log("[DEBUG] Executing bridge transaction...");
      const bridgeResult = await stargateServiceV2.executeBridge(
        bridgeQuote,
        userId
      );

      if (!bridgeResult?.transactionHash && !bridgeResult?.finalTxHash) {
        throw new Error("Bridge execution failed - no transaction hash received");
      }

      const bridgeTxHash = bridgeResult.transactionHash || bridgeResult.finalTxHash;
      
      // Update transaction with bridge hash
      await transactionHistoryService.updateTransactionHash(transactionId, bridgeTxHash);
      console.log(`[DEBUG] Bridge transaction submitted: ${bridgeTxHash}`);

      // Step 4: Wait for bridge completion
      if (updateCallback) {
        updateCallback({
          step: "waiting-bridge",
          message: "Waiting for bridge completion...",
          progress: 50,
          bridgeTransactionHash: bridgeTxHash,
        });
      }

      console.log("[DEBUG] Monitoring bridge completion...");
      const bridgeCompletion = await this.waitForBridgeCompletion(
        userAddress,
        sourceChainId,
        targetChainId,
        usdcAmount,
        timeout // Use dynamic timeout
      );

      if (!bridgeCompletion.success) {
        throw new Error(`Bridge completion failed: ${bridgeCompletion.error}`);
      }

      // Add 60-second delay between bridge and swap for cross-chain trades
      console.log("[DEBUG] Adding 60-second delay before swap to ensure bridge settlement...");
      if (updateCallback) {
        updateCallback({
          step: "waiting-settlement",
          message: "Waiting 60 seconds for bridge settlement before swap...",
          progress: 65,
        });
      }
      
      await new Promise(resolve => setTimeout(resolve, 60000)); // 60 second delay
      console.log("[DEBUG] 60-second delay completed, proceeding with swap...");

      // Step 5: Execute token swap on target chain
      if (updateCallback) {
        updateCallback({
          step: "swapping",
          message: `Swapping USDC for token on ${targetChainConfig?.name}`,
          progress: 75,
        });
      }

      console.log("[DEBUG] Executing token swap on target chain...");
      
      // Clear balance cache to get fresh balances
      await balanceService.clearBalanceCache(userAddress);
      
      // Execute the swap using LiFi
      const enhancedLifiClient = (await import("../lib/lifiClient.js")).default;
      await enhancedLifiClient.initialize();
      
      // Get swap quote
      const swapQuoteRequest = {
        fromChainId: targetChainId,
        toChainId: targetChainId,
        fromTokenAddress: targetChainConfig?.usdcAddress,
        toTokenAddress: tokenAddress,
        fromAmount: (parseFloat(usdcAmount) * 1000000).toString(), // Convert to USDC wei (6 decimals)
        fromAddress: userAddress,
        slippage: slippage, // Use dynamic slippage
      };

      const swapQuoteResponse = await enhancedLifiClient.getQuote(swapQuoteRequest);
      if (!swapQuoteResponse?.success || !swapQuoteResponse?.data) {
        throw new Error(`Swap quote failed: ${swapQuoteResponse?.error || 'Unknown error'}`);
      }

      const swapRoute = swapQuoteResponse.data.route;
      
      // Execute the swap
      const swapResult = await enhancedLifiClient.executeRoute(
        swapRoute,
        userId,
        (swapUpdate) => {
          if (updateCallback) {
            updateCallback({
              step: "swapping",
              message: swapUpdate.message || `Swap ${swapUpdate.status}`,
              progress: 75 + (swapUpdate.progress || 0) * 0.25,
            });
          }
        }
      );

      if (!swapResult?.transactionHash) {
        throw new Error("Swap execution failed - no transaction hash received");
      }

      console.log(`[DEBUG] Swap transaction submitted: ${swapResult.transactionHash}`);

      // Step 6: Complete transaction record
      await transactionHistoryService.completeTransaction(
        transactionId,
        swapResult.transactionHash,
        swapQuoteResponse.data.outputAmount
      );

      if (updateCallback) {
        updateCallback({
          step: "completed",
          message: "Cross-chain purchase completed successfully",
          progress: 100,
        });
      }

      return {
        success: true,
        transactionId: transactionId,
        bridgeTransactionHash: bridgeTxHash,
        swapTransactionHash: swapResult.transactionHash,
        inputAmount: usdcAmount,
        outputAmount: swapQuoteResponse.data.outputAmount,
        bridgeQuote: bridgeQuote.quote,
        swapQuote: swapRoute,
      };

    } catch (error) {
      console.error("[DEBUG] Cross-chain purchase execution failed:", error.message);
      logger.error("Failed to execute cross-chain purchase", {
        error: error.message,
        component: "TokenPurchaseService",
        tokenAddress,
        targetChainId,
        sourceChainId,
        usdcAmount,
        userId,
      });

      // Mark transaction as failed if we created one
      if (transactionId) {
        try {
          await transactionHistoryService.failTransaction(transactionId, error.message);
        } catch (dbError) {
          console.error("[DEBUG] Failed to update transaction as failed:", dbError.message);
        }
      }

      if (updateCallback) {
        updateCallback({
          step: "failed",
          message: `Cross-chain purchase failed: ${error.message}`,
          progress: 0,
          error: error.message,
        });
      }

      return {
        success: false,
        error: error.message,
        details: error,
      };
    }
  }

  /**
   * Wait for bridge completion by monitoring destination chain balance
   */
  async waitForBridgeCompletion(userAddress, sourceChainId, targetChainId, expectedAmount, timeoutMs = 10 * 60 * 1000) {
    const startTime = Date.now();
    const checkInterval = 30000; // Check every 30 seconds
    
    try {
      // Get initial destination balance
      const initialBalance = await balanceService.getUSDCBalance(userAddress, targetChainId);
      const initialAmount = parseFloat(initialBalance.formatted);
      
      console.log(`[DEBUG] Initial ${targetChainId} balance: $${initialAmount.toFixed(6)} USDC`);
      
      while (Date.now() - startTime < timeoutMs) {
        await new Promise(resolve => setTimeout(resolve, checkInterval));
        
        // Clear cache and check current balance
        await balanceService.clearBalanceCache(userAddress);
        const currentBalance = await balanceService.getUSDCBalance(userAddress, targetChainId);
        const currentAmount = parseFloat(currentBalance.formatted);
        const difference = currentAmount - initialAmount;
        
        console.log(`[DEBUG] Current ${targetChainId} balance: $${currentAmount.toFixed(6)} USDC (change: ${difference > 0 ? '+' : ''}${difference.toFixed(6)})`);
        
        if (difference > 0.000001) { // Allow for small rounding differences
          console.log(`[DEBUG] Bridge completed! ${difference.toFixed(6)} USDC received`);
          return {
            success: true,
            bridgedAmount: difference,
            totalTime: Date.now() - startTime,
          };
        }
      }
      
      // Timeout reached
      return {
        success: false,
        error: 'Bridge completion timeout - funds may still be processing',
        totalTime: Date.now() - startTime,
      };
    } catch (error) {
      return {
        success: false,
        error: `Bridge monitoring failed: ${error.message}`,
        totalTime: Date.now() - startTime,
      };
    }
  }

  /**
   * Enhanced purchase method that supports both same-chain and cross-chain strategies
   * This version accepts a pre-determined strategy to avoid duplicate balance checks
   */
  async executeWithPredeterminedStrategy(
    tokenAddress,
    chainId,
    usdcAmount,
    userId,
    strategy,
    updateCallback,
  ) {
    console.log("[DEBUG] *** executeWithPredeterminedStrategy method entry ***");
    console.log("[DEBUG] Parameters:", { tokenAddress, chainId, usdcAmount, userId, strategyType: strategy?.strategy });
    
    try {
      console.log("[DEBUG] About to call ensureInitialized...");
      await this.ensureInitialized();
      console.log("[DEBUG] ensureInitialized completed successfully");
    } catch (ensureError) {
      console.error("[ERROR] ensureInitialized failed:", ensureError.message);
      throw ensureError;
    }

    try {
      console.log("[DEBUG] About to get CDP wallet for user:", userId);
      const walletInfo = await cdpWalletService.getWalletForUser(userId);
      if (!walletInfo) {
        throw new Error(`CDP wallet not found for user ${userId}`);
      }
      console.log("[DEBUG] CDP wallet obtained successfully for user:", userId);

      const userAddress = walletInfo.viemAddress;
      console.log("[DEBUG] User address:", userAddress);

      if (!strategy.viable) {
        console.log("[DEBUG] Strategy not viable:", strategy.reason);
        return {
          success: false,
          error: strategy.reason,
          strategy: strategy.strategy,
        };
      }

      logger.info("Executing purchase with predetermined strategy", {
        component: "TokenPurchaseService",
        strategy: strategy.strategy,
        tokenAddress,
        chainId,
        usdcAmount,
        userId,
      });

      console.log(`[DEBUG] Executing strategy: ${strategy.strategy}`);
      console.log(`[DEBUG] Source chain: ${strategy.sourceChain}, Target chain: ${strategy.targetChain}`);
      console.log(`[DEBUG] Strategy object:`, JSON.stringify(strategy, null, 2));

      // Execute based on strategy
      console.log(`[DEBUG] About to check strategy type: ${strategy.strategy}`);
      console.log(`[DEBUG] Strategy object keys:`, Object.keys(strategy));
      console.log(`[DEBUG] Strategy comparison test:`, {
        'strategy.strategy': strategy.strategy,
        'typeof strategy.strategy': typeof strategy.strategy,
        'strict same chain': strategy.strategy === "SAME_CHAIN_PURCHASE",
        'strict cross chain': strategy.strategy === "CROSS_CHAIN_PURCHASE"
      });
      
      if (strategy.strategy === "SAME_CHAIN_PURCHASE") {
        console.log("[DEBUG] Executing same-chain purchase...");
        return await this.executeTokenPurchase(
          tokenAddress,
          chainId,
          usdcAmount,
          userAddress,
          { userId },
          updateCallback,
        );
      } else if (strategy.strategy === "CROSS_CHAIN_PURCHASE") {
        console.log("[DEBUG] *** CROSS_CHAIN_PURCHASE branch reached! ***");
        console.log("[DEBUG] Executing cross-chain purchase...");
        console.log("[DEBUG] About to call this.executeCrossChainPurchase with params:", {
          tokenAddress,
          targetChain: strategy.targetChain,
          sourceChain: strategy.sourceChain,
          usdcAmount,
          userId
        });
        
        let result;
        try {
          console.log("[DEBUG] *** About to call executeCrossChainPurchase method ***");
          result = await this.executeCrossChainPurchase(
            tokenAddress,
            strategy.targetChain,
            strategy.sourceChain,
            usdcAmount,
            userId,
            updateCallback,
            { slippage: 0.10, timeout: 600000 } // 10% slippage, 10 min timeout for bot operations
          );
          console.log("[DEBUG] Cross-chain purchase completed, result:", { success: result?.success, error: result?.error });
        } catch (crossChainError) {
          console.error("[ERROR] Cross-chain purchase threw error:", crossChainError.message);
          console.error("[ERROR] Stack trace:", crossChainError.stack);
          result = {
            success: false,
            error: crossChainError.message,
            details: crossChainError
          };
        }
        
        console.log("[DEBUG] Cross-chain purchase final result:", { success: result?.success, error: result?.error });
        return result;
      } else if (strategy.strategy === "MULTI_CHAIN_CONSOLIDATION") {
        console.log("[DEBUG] *** MULTI_CHAIN_CONSOLIDATION branch reached ***");
        console.log(`[DEBUG] About to call executeMultiChainConsolidation with params:`, {
          tokenAddress,
          strategyType: strategy.strategy,
          usdcAmount,
          userId,
          hasCallback: !!updateCallback
        });
        const result = await this.executeMultiChainConsolidation(
          tokenAddress,
          strategy,
          usdcAmount,
          userId,
          updateCallback,
        );
        console.log("[DEBUG] *** Multi-chain consolidation result ***:", result);
        return result;
      } else {
        console.log(`[DEBUG] Unsupported strategy: ${strategy.strategy}`);
        return {
          success: false,
          error: strategy.reason,
          strategy: strategy.strategy,
        };
      }
    } catch (error) {
      console.error("[ERROR] executeWithPredeterminedStrategy caught error:", error.message);
      console.error("[ERROR] Stack trace:", error.stack);
      logger.error("Failed to execute purchase with predetermined strategy", {
        error: error.message,
        component: "TokenPurchaseService",
        tokenAddress,
        chainId,
        usdcAmount,
        userId,
      });

      return {
        success: false,
        error: error.message,
        details: error,
      };
    }
  }

  /**
   * Enhanced purchase method that supports both same-chain and cross-chain strategies
   */
  async purchaseTokenWithStrategy(
    tokenAddress,
    chainId,
    usdcAmount,
    userId,
    updateCallback,
  ) {
    await this.ensureInitialized();

    try {
      const walletInfo = await cdpWalletService.getWalletForUser(userId);
      if (!walletInfo) {
        throw new Error(`CDP wallet not found for user ${userId}`);
      }

      const userAddress = walletInfo.viemAddress;

      // Step 1: Determine optimal purchase strategy
      const token = {
        address: tokenAddress,
        chain_id: chainId,
        symbol: tokenAddress === "0x0000000000000000000000000000000000000000" ? "ETH" : "TOKEN"
      };
      
      const strategy = await this.determinePurchaseStrategy(
        token,
        usdcAmount,
        userAddress,
      );

      if (!strategy.viable) {
        return {
          success: false,
          error: strategy.reason,
          strategy: strategy.strategy,
        };
      }

      logger.info("Executing purchase with strategy", {
        component: "TokenPurchaseService",
        strategy: strategy.strategy,
        tokenAddress,
        chainId,
        usdcAmount,
        userId,
      });

      // Step 2: Execute based on strategy
      if (strategy.strategy === "SAME_CHAIN_PURCHASE") {
        return await this.executeTokenPurchase(
          tokenAddress,
          chainId,
          usdcAmount,
          userAddress,
          { userId },
          updateCallback,
        );
      } else if (strategy.strategy === "CROSS_CHAIN_PURCHASE") {
        return await this.executeCrossChainPurchase(
          tokenAddress,
          strategy.targetChain,
          strategy.sourceChain,
          usdcAmount,
          userId,
          updateCallback,
          { slippage: 0.10, timeout: 600000 } // 10% slippage, 10 min timeout for bot operations
        );
      } else {
        return {
          success: false,
          error: strategy.reason,
          strategy: strategy.strategy,
        };
      }
    } catch (error) {
      logger.error("Failed to execute purchase with strategy", {
        error: error.message,
        component: "TokenPurchaseService",
        tokenAddress,
        chainId,
        usdcAmount,
        userId,
      });

      return {
        success: false,
        error: error.message,
        details: error,
      };
    }
  }

  /**
   * Check if purchase is viable and return strategy
   */
  async validatePurchaseViabilityWithStrategy(
    tokenAddress,
    chainId,
    usdcAmount,
    userAddress,
  ) {
    try {
      const strategy = await this.determinePurchaseStrategy(
        tokenAddress,
        chainId,
        usdcAmount,
        userAddress,
      );
      return strategy;
    } catch (error) {
      logger.error("Failed to validate purchase viability with strategy", {
        error: error.message,
        component: "TokenPurchaseService",
        tokenAddress,
        chainId,
        usdcAmount,
        userAddress,
      });

      return {
        strategy: "ERROR",
        viable: false,
        reason: error.message,
      };
    }
  }

  /**
   * Check service readiness including bridge components
   */
  isReady() {
    return (
      this.initialized &&
      enhancedLifiClient.isReady() &&
      balanceService.isReady() &&
      stargateService.initialized &&
      bridgeService.initialized
    );
  }

  /**
   * Execute direct token swap without strategy determination
   * Used after cross-chain bridging when we know USDC is available on target chain
   */
  async executeDirectTokenSwap(
    tokenAddress,
    chainId,
    usdcAmount,
    userAddress,
    options = {},
  ) {
    try {
      logger.info("Executing direct token swap", {
        component: "TokenPurchaseService",
        tokenAddress,
        chainId,
        usdcAmount,
        userAddress,
      });

      // Get quotes and execute swap directly using LiFi
      const quoteResponse = await enhancedLifiClient.getQuote({
        fromChainId: chainId,
        toChainId: chainId,
        fromTokenAddress: balanceService.getUSDCAddress(chainId),
        toTokenAddress: tokenAddress,
        fromAmount: parseUnits(usdcAmount.toString(), 6).toString(),
        fromAddress: userAddress,
        slippage: 0.10, // 10% slippage for bot operations
      });

      if (!quoteResponse.success || !quoteResponse.data) {
        throw new Error("Failed to get quote for direct swap");
      }

      const route = quoteResponse.data.route;

      // Execute the swap
      const result = await enhancedLifiClient.executeRoute(
        route,
        options.userId,
        (update) => {
          logger.info("Direct swap progress", {
            component: "TokenPurchaseService",
            status: update.status,
            message: update.message,
          });
        }
      );

      if (!result?.transactionHash) {
        throw new Error("Direct swap failed - no transaction hash");
      }

      // Record transaction if userId provided
      if (options.userId) {
        const transactionId = uuidv4();
        await this.recordTransaction({
          id: transactionId,
          userAddress,
          transactionType: "purchase",
          tokenAddress,
          tokenSymbol: tokenAddress === "0x0000000000000000000000000000000000000000" ? "ETH" : "TOKEN",
          tokenChainId: chainId,
          inputAmount: parseFloat(usdcAmount),
          outputAmount: result.outputAmount || "0",
          sourceChainId: chainId,
          destinationChainId: chainId,
          sourceTxHash: result.transactionHash,
          status: "completed",
          userId: options.userId,
        });

        return {
          success: true,
          transactionId,
          txHash: result.transactionHash,
          outputAmount: result.outputAmount,
          inputAmount: usdcAmount,
          strategy: "DIRECT_SWAP",
        };
      }

      return {
        success: true,
        txHash: result.transactionHash,
        outputAmount: result.outputAmount,
        inputAmount: usdcAmount,
        strategy: "DIRECT_SWAP",
      };

    } catch (error) {
      logger.error("Direct token swap failed", {
        component: "TokenPurchaseService",
        error: error.message,
        tokenAddress,
        chainId,
        usdcAmount,
        userAddress,
      });

      return {
        success: false,
        error: error.message,
        strategy: "DIRECT_SWAP",
      };
    }
  }

  /**
   * Execute multi-chain consolidation purchase
   * Bridge from multiple source chains to target chain, then execute purchase
   */
  async executeMultiChainConsolidation(
    tokenAddress,
    strategy,
    usdcAmount,
    userId,
    updateCallback,
  ) {
    console.log("[DEBUG] executeMultiChainConsolidation called with:", {
      tokenAddress,
      strategy: strategy.strategy,
      usdcAmount,
      userId
    });
    
    let transactionId;

    try {
      await this.ensureInitialized();
      console.log("[DEBUG] Services initialized");

      const walletInfo = await cdpWalletService.getWalletForUser(userId);
      if (!walletInfo) {
        console.log("[ERROR] CDP wallet not found for user", userId);
        throw new Error(`CDP wallet not found for user ${userId}`);
      }
      console.log("[DEBUG] Wallet info obtained:", walletInfo.viemAddress);

      const userAddress = walletInfo.viemAddress;
      const { targetChain, consolidationPlan, sourceChains } = strategy;
      console.log("[DEBUG] Extracted strategy details:", { targetChain, sourceChains: sourceChains?.length });

      logger.info("Starting multi-chain consolidation purchase", {
        component: "TokenPurchaseService",
        tokenAddress,
        targetChain,
        totalRequired: usdcAmount,
        sourceChains: sourceChains.length,
        userId,
      });

      console.log("[DEBUG] Creating transaction record");
      // Create transaction record
      transactionId = uuidv4();
      
      await this.recordTransaction({
        id: transactionId,
        userAddress,
        transactionType: "multi_chain_purchase",
        tokenAddress,
        tokenSymbol: tokenAddress === "0x0000000000000000000000000000000000000000" ? "ETH" : "TOKEN",
        tokenChainId: targetChain,
        inputAmount: parseFloat(usdcAmount),
        outputAmount: "0", // Will be updated after purchase
        sourceChainId: sourceChains[0].chainId,
        targetChainId: targetChain,
        lifiRouteId: null,
        transactionHash: null,
        bridgeTransactionHash: null,
        status: "pending",
        errorMessage: null,
        timestamp: new Date().toISOString(),
        metadata: JSON.stringify({
          consolidationPlan,
          sourceChains: sourceChains.map(s => s.chainId),
        }),
      });

      updateCallback?.(
        `Starting multi-chain consolidation from ${sourceChains.length} chains...`,
        0.1,
      );

      console.log("[DEBUG] Starting bridge execution for first source chain");
      // For this implementation, we'll use the first (largest) source chain
      const primarySource = sourceChains[0];
      const bridgeAmount = primarySource.bridgeAmount;
      
      console.log("[DEBUG] Bridge details:", {
        sourceChain: primarySource.chainId,
        targetChain,
        amount: bridgeAmount
      });

      updateCallback?.(
        `Bridging ${bridgeAmount.toFixed(6)} USDC from ${primarySource.chainName} to Base...`,
        0.2,
      );

      // Get bridge quote
      console.log("[DEBUG] Getting bridge quote");
      const bridgeQuote = await this.stargateServiceV2.getBridgeQuote(
        primarySource.chainId,
        targetChain,
        parseUnits(bridgeAmount.toString(), 6).toString(),
        userAddress,
      );

      console.log("[DEBUG] Bridge quote received:", bridgeQuote);

      // Execute bridge
      console.log("[DEBUG] Executing bridge");
      const bridgeResult = await this.stargateServiceV2.executeBridge(
        bridgeQuote,
        userAddress,
      );

      if (!bridgeResult.success) {
        throw new Error(`Bridge from ${primarySource.chainName} failed: ${bridgeResult.error}`);
      }

      console.log("[DEBUG] Bridge completed:", bridgeResult.transactionHash);

      // Update transaction status
      await this.updateTransactionStatus(transactionId, "bridging_completed", {
        bridgeResults: [{
          sourceChain: primarySource.chainId,
          targetChain,
          amount: bridgeAmount,
          txHash: bridgeResult.transactionHash,
        }],
      });

      updateCallback?.("Bridge completed. Waiting for settlement...", 0.6);

      // Wait for bridge settlement - 60 second delay for cross-chain trades
      console.log("[DEBUG] Waiting 60 seconds for bridge settlement");
      await new Promise(resolve => setTimeout(resolve, 60000)); // Wait 60 seconds

      // Execute token purchase on target chain
      updateCallback?.("Executing token purchase on target chain...", 0.8);

      console.log("[DEBUG] Executing token purchase after bridge");
      const purchaseResult = await this.executeDirectTokenSwap(
        tokenAddress,
        targetChain,
        usdcAmount,
        userAddress,
        { userId },
      );

      console.log("[DEBUG] Purchase result:", purchaseResult);

      // Update final transaction status
      await this.updateTransactionStatus(transactionId, purchaseResult.success ? "completed" : "failed", {
        purchaseTxHash: purchaseResult.transactionHash,
        tokensPurchased: purchaseResult.tokenAmount,
        finalBalance: purchaseResult.finalBalance,
        error: purchaseResult.error,
      });

      updateCallback?.("Multi-chain consolidation completed!", 1.0);

      return {
        success: purchaseResult.success,
        transactionHash: purchaseResult.transactionHash,
        tokenAmount: purchaseResult.tokenAmount,
        bridgeHashes: [bridgeResult.transactionHash],
        strategy: "MULTI_CHAIN_CONSOLIDATION",
        transactionId,
        error: purchaseResult.error,
      };

    } catch (error) {
      logger.error("Multi-chain consolidation failed", {
        component: "TokenPurchaseService",
        error: error.message,
        tokenAddress,
        userId,
      });

      // Update transaction status to failed
      if (transactionId) {
        await this.updateTransactionStatus(transactionId, "failed", {
          errorMessage: error.message,
        });
      }

      return {
        success: false,
        error: error.message,
        strategy: "MULTI_CHAIN_CONSOLIDATION",
        transactionId,
      };
    }
  }

  /**
   * Execute token swap on target chain after bridge completion
   * This method would typically be called by a monitoring service or callback
   */
  async executeTokenSwapAfterBridge(
    transactionId,
    tokenAddress,
    targetChainId,
    usdcAmount,
    userAddress,
  ) {
    try {
      logger.info("Executing token swap after bridge completion", {
        component: "TokenPurchaseService",
        transactionId,
        tokenAddress,
        targetChainId,
        usdcAmount,
        userAddress,
      });

      // Execute the same-chain token swap using LiFi
      const swapResult = await this.executeTokenPurchase(
        tokenAddress,
        targetChainId,
        usdcAmount,
        userAddress,
        { skipBalanceCheck: true }, // Skip balance check since we just bridged
      );

      // Update transaction with swap results
      await this.updateTransactionStatus(transactionId, {
        status: swapResult.success ? "completed" : "failed",
        destinationTxHash: swapResult.transactionHash,
        outputAmount: swapResult.outputAmount,
        swapFee: swapResult.swapFee,
        gasUsed: swapResult.gasUsed,
        completedAt: new Date(),
        errorMessage: swapResult.success ? null : swapResult.error,
      });

      return swapResult;
    } catch (error) {
      logger.error("Token swap after bridge failed", {
        component: "TokenPurchaseService",
        error: error.message,
        transactionId,
        tokenAddress,
        userAddress,
      });

      await this.updateTransactionStatus(transactionId, {
        status: "failed",
        errorMessage: error.message,
      });

      throw error;
    }
  }
}

// Create singleton instance
const tokenPurchaseService = new TokenPurchaseService();

export default tokenPurchaseService;
export { TokenPurchaseService };
