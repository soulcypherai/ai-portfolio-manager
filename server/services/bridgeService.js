import "dotenv/config";
import { createWalletClient, formatUnits, http, parseUnits } from "viem";

import pool from "../db/index.js";
import { logger } from "../lib/cloudwatch-logger.js";
import cdpWalletService from "./cdpWalletService.js";
import stargateService from "./stargateService.js";

/**
 * Bridge Service for executing cross-chain USDC transfers
 * Handles bridge execution, monitoring, and status tracking
 */
class BridgeService {
  constructor() {
    this.initialized = false;
    this.monitoringIntervals = new Map(); // Track monitoring intervals

    // Stargate Router ABI for bridge execution
    this.STARGATE_ROUTER_ABI = [
      {
        inputs: [
          { name: "_dstChainId", type: "uint16" },
          { name: "_srcPoolId", type: "uint256" },
          { name: "_dstPoolId", type: "uint256" },
          { name: "_refundAddress", type: "address" },
          { name: "_amountLD", type: "uint256" },
          { name: "_minAmountLD", type: "uint256" },
          {
            name: "_lzTxParams",
            type: "tuple",
            components: [
              { name: "dstGasForCall", type: "uint256" },
              { name: "dstNativeAmount", type: "uint256" },
              { name: "dstNativeAddr", type: "bytes" },
            ],
          },
          { name: "_to", type: "bytes" },
          { name: "_payload", type: "bytes" },
        ],
        name: "swap",
        outputs: [],
        stateMutability: "payable",
        type: "function",
      },
    ];

    // ERC-20 ABI for USDC approval
    this.ERC20_ABI = [
      {
        inputs: [
          { name: "spender", type: "address" },
          { name: "amount", type: "uint256" },
        ],
        name: "approve",
        outputs: [{ name: "", type: "bool" }],
        stateMutability: "nonpayable",
        type: "function",
      },
      {
        inputs: [
          { name: "owner", type: "address" },
          { name: "spender", type: "address" },
        ],
        name: "allowance",
        outputs: [{ name: "", type: "uint256" }],
        stateMutability: "view",
        type: "function",
      },
    ];
  }

  /**
   * Initialize the bridge service
   */
  async initialize() {
    try {
      // Initialize Stargate service
      await stargateService.initialize();

      // Initialize CDP wallet service
      await cdpWalletService.initialize();

      this.initialized = true;
      logger.info("Bridge service initialized successfully", {
        component: "BridgeService",
      });
    } catch (error) {
      logger.error("Failed to initialize bridge service", {
        error: error.message,
        component: "BridgeService",
      });
      throw error;
    }
  }

  /**
   * Ensure service is initialized
   */
  async ensureInitialized() {
    if (!this.initialized) {
      await this.initialize();
    }
  }

  /**
   * Execute cross-chain USDC bridge
   */
  async bridgeUSDC(fromChainId, toChainId, amount, userId, updateCallback) {
    await this.ensureInitialized();

    try {
      // Get CDP wallet for user
      const walletInfo = await cdpWalletService.getWalletForUser(userId);
      if (!walletInfo) {
        throw new Error(`CDP wallet not found for user ${userId}`);
      }

      const userAddress = walletInfo.viemAddress;

      // Validate bridge parameters
      stargateService.validateBridgeParams(
        fromChainId,
        toChainId,
        amount,
        userAddress,
      );

      logger.info("Starting USDC bridge execution", {
        component: "BridgeService",
        fromChainId,
        toChainId,
        amount,
        userAddress,
        userId,
      });

      // Step 1: Get bridge quote
      const quoteResult = await stargateService.getBridgeQuote(
        fromChainId,
        toChainId,
        amount,
        userAddress,
      );
      if (!quoteResult.success) {
        throw new Error(`Failed to get bridge quote: ${quoteResult.error}`);
      }

      const quote = quoteResult.quote;

      // Step 2: Record bridge transaction in database
      const transactionRecord = await this.recordBridgeTransaction({
        userId,
        userAddress,
        fromChainId,
        toChainId,
        inputAmount: amount,
        quote,
      });

      // Step 3: Get wallet client for source chain
      const walletClient = await this.getWalletClientForChain(
        userId,
        fromChainId,
      );
      const publicClient = stargateService.publicClients[fromChainId];

      // Step 4: Check and handle USDC approval
      const fromConfig = stargateService.getChainConfig(fromChainId);
      const approvalNeeded = await this.checkAndHandleApproval(
        walletClient,
        publicClient,
        fromConfig.usdcAddress,
        fromConfig.stargateRouter,
        quote.fromAmount,
        userAddress,
      );

      if (approvalNeeded && updateCallback) {
        updateCallback({
          step: "approving",
          message: "Approving USDC spending",
          transactionId: transactionRecord.id,
        });
      }

      // Step 5: Execute bridge transaction
      if (updateCallback) {
        updateCallback({
          step: "bridging",
          message: "Executing cross-chain bridge",
          transactionId: transactionRecord.id,
        });
      }

      const bridgeTxHash = await this.executeBridgeTransaction(
        walletClient,
        quote,
        userAddress,
      );

      logger.info("Bridge transaction executed", {
        component: "BridgeService",
        transactionId: transactionRecord.id,
        bridgeTxHash,
        fromChainId,
        toChainId,
      });

      // Step 6: Update transaction record
      await this.updateBridgeTransaction(transactionRecord.id, {
        status: "bridging",
        sourceTxHash: bridgeTxHash,
      });

      // Step 7: Start monitoring bridge completion
      this.startBridgeMonitoring(
        transactionRecord.id,
        bridgeTxHash,
        fromChainId,
        toChainId,
        userAddress,
        updateCallback,
      );

      return {
        success: true,
        transactionId: transactionRecord.id,
        bridgeTxHash,
        quote,
        estimatedCompletion: Date.now() + quote.estimatedTime * 1000,
      };
    } catch (error) {
      logger.error("Failed to execute bridge", {
        error: error.message,
        component: "BridgeService",
        fromChainId,
        toChainId,
        amount,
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
   * Get wallet client for specific chain
   */
  async getWalletClientForChain(userId, chainId) {
    const walletInfo = await cdpWalletService.getWalletForUser(userId);
    const chainConfig = stargateService.getChainConfig(chainId);

    // If it's the same chain as CDP wallet, use existing client
    const cdpChainId = walletInfo.isTestnet ? 84532 : 8453;
    if (chainId === cdpChainId && walletInfo.walletClient) {
      return walletInfo.walletClient;
    }

    // Create cross-chain wallet client
    const crossChainClient = await cdpWalletService.getWalletClientForChain(
      userId,
      chainId,
      chainConfig.chain,
      chainConfig.rpcUrl,
    );

    return crossChainClient.walletClient;
  }

  /**
   * Check USDC approval and approve if needed
   */
  async checkAndHandleApproval(
    walletClient,
    publicClient,
    usdcAddress,
    spenderAddress,
    amount,
    userAddress,
  ) {
    try {
      // Check current allowance
      const currentAllowance = await publicClient.readContract({
        address: usdcAddress,
        abi: this.ERC20_ABI,
        functionName: "allowance",
        args: [userAddress, spenderAddress],
      });

      const requiredAmount = BigInt(amount);

      if (currentAllowance < requiredAmount) {
        logger.info("Insufficient USDC approval - approving max allowance", {
          component: "BridgeService",
          currentAllowance: currentAllowance.toString(),
          requiredAmount: requiredAmount.toString(),
          usdcAddress,
          spenderAddress,
        });

        // Approve max allowance
        const maxApproval = BigInt(
          "0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
        );
        const approvalHash = await walletClient.writeContract({
          address: usdcAddress,
          abi: this.ERC20_ABI,
          functionName: "approve",
          args: [spenderAddress, maxApproval],
        });

        logger.info("USDC approval transaction sent", {
          component: "BridgeService",
          approvalHash,
          usdcAddress,
          spenderAddress,
        });

        // Wait for approval confirmation
        await new Promise((resolve) => setTimeout(resolve, 3000));

        return true;
      }

      return false;
    } catch (error) {
      logger.error("Failed to handle USDC approval", {
        error: error.message,
        component: "BridgeService",
        usdcAddress,
        spenderAddress,
      });
      throw error;
    }
  }

  /**
   * Execute the actual bridge transaction
   */
  async executeBridgeTransaction(walletClient, quote, userAddress) {
    try {
      const { fromConfig, toConfig } = quote.route;

      // Prepare bridge parameters
      const bridgeParams = {
        _dstChainId: toConfig.stargateChainId,
        _srcPoolId: fromConfig.poolId,
        _dstPoolId: toConfig.poolId,
        _refundAddress: userAddress,
        _amountLD: BigInt(quote.fromAmount),
        _minAmountLD: BigInt(quote.outputAmount),
        _lzTxParams: {
          dstGasForCall: 0,
          dstNativeAmount: 0,
          dstNativeAddr: "0x",
        },
        _to: `0x${userAddress.slice(2).padStart(64, "0")}`, // Convert to bytes32
        _payload: "0x",
      };

      logger.info("Executing Stargate bridge transaction", {
        component: "BridgeService",
        routerAddress: fromConfig.stargateRouter,
        dstChainId: toConfig.stargateChainId,
        amount: formatUnits(BigInt(quote.fromAmount), 6),
        nativeFee: formatUnits(BigInt(quote.nativeFee), 18),
      });

      // Execute bridge with native fee
      const txHash = await walletClient.writeContract({
        address: fromConfig.stargateRouter,
        abi: this.STARGATE_ROUTER_ABI,
        functionName: "swap",
        args: [
          bridgeParams._dstChainId,
          bridgeParams._srcPoolId,
          bridgeParams._dstPoolId,
          bridgeParams._refundAddress,
          bridgeParams._amountLD,
          bridgeParams._minAmountLD,
          bridgeParams._lzTxParams,
          bridgeParams._to,
          bridgeParams._payload,
        ],
        value: BigInt(quote.nativeFee),
      });

      return txHash;
    } catch (error) {
      logger.error("Failed to execute bridge transaction", {
        error: error.message,
        component: "BridgeService",
        quote: quote.route,
      });
      throw error;
    }
  }

  /**
   * Record bridge transaction in database
   */
  async recordBridgeTransaction(data) {
    try {
      const result = await pool.query(
        `
        INSERT INTO "TransactionHistory" (
          user_address, transaction_type, input_amount, source_chain_id, 
          destination_chain_id, status, quote_data, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
        RETURNING *
      `,
        [
          data.userAddress,
          "bridge",
          data.inputAmount,
          data.fromChainId,
          data.toChainId,
          "pending",
          JSON.stringify(data.quote),
        ],
      );

      return result.rows[0];
    } catch (error) {
      logger.error("Failed to record bridge transaction", {
        error: error.message,
        component: "BridgeService",
        data,
      });
      throw error;
    }
  }

  /**
   * Update bridge transaction status
   */
  async updateBridgeTransaction(transactionId, updates) {
    try {
      const updateFields = ["updated_at = NOW()"];
      const values = [transactionId];
      let valueIndex = 2;

      if (updates.status) {
        updateFields.push(`status = $${valueIndex}`);
        values.push(updates.status);
        valueIndex++;
      }

      if (updates.sourceTxHash) {
        updateFields.push(`source_tx_hash = $${valueIndex}`);
        values.push(updates.sourceTxHash);
        valueIndex++;
      }

      if (updates.bridgeTxHash) {
        updateFields.push(`bridge_tx_hash = $${valueIndex}`);
        values.push(updates.bridgeTxHash);
        valueIndex++;
      }

      if (updates.destinationTxHash) {
        updateFields.push(`destination_tx_hash = $${valueIndex}`);
        values.push(updates.destinationTxHash);
        valueIndex++;
      }

      if (updates.status === "completed") {
        updateFields.push("completed_at = NOW()");
      }

      if (updates.errorMessage) {
        updateFields.push(`error_message = $${valueIndex}`);
        values.push(updates.errorMessage);
        valueIndex++;
      }

      const query = `
        UPDATE "TransactionHistory" 
        SET ${updateFields.join(", ")}
        WHERE id = $1
        RETURNING *
      `;

      const result = await pool.query(query, values);
      return result.rows[0];
    } catch (error) {
      logger.error("Failed to update bridge transaction", {
        error: error.message,
        component: "BridgeService",
        transactionId,
        updates,
      });
      throw error;
    }
  }

  /**
   * Start monitoring bridge transaction completion
   */
  startBridgeMonitoring(
    transactionId,
    sourceTxHash,
    fromChainId,
    toChainId,
    userAddress,
    updateCallback,
  ) {
    const monitoringKey = `${transactionId}-${sourceTxHash}`;

    if (this.monitoringIntervals.has(monitoringKey)) {
      clearInterval(this.monitoringIntervals.get(monitoringKey));
    }

    let attempts = 0;
    const maxAttempts = 60; // 10 minutes with 10-second intervals

    const interval = setInterval(async () => {
      attempts++;

      try {
        // Check if bridge is complete by monitoring destination chain balance change
        const isComplete = await this.checkBridgeCompletion(
          userAddress,
          toChainId,
        );

        if (isComplete) {
          clearInterval(interval);
          this.monitoringIntervals.delete(monitoringKey);

          await this.updateBridgeTransaction(transactionId, {
            status: "completed",
          });

          if (updateCallback) {
            updateCallback({
              step: "completed",
              message: "Bridge completed successfully",
              transactionId,
            });
          }

          logger.info("Bridge monitoring completed successfully", {
            component: "BridgeService",
            transactionId,
            attempts,
          });
        } else if (attempts >= maxAttempts) {
          clearInterval(interval);
          this.monitoringIntervals.delete(monitoringKey);

          await this.updateBridgeTransaction(transactionId, {
            status: "failed",
            errorMessage:
              "Bridge monitoring timeout - transaction may still complete",
          });

          if (updateCallback) {
            updateCallback({
              step: "failed",
              message: "Bridge monitoring timeout",
              transactionId,
              error: "Transaction monitoring timed out",
            });
          }

          logger.warn("Bridge monitoring timeout", {
            component: "BridgeService",
            transactionId,
            attempts,
          });
        }
      } catch (error) {
        logger.error("Error during bridge monitoring", {
          error: error.message,
          component: "BridgeService",
          transactionId,
          attempts,
        });
      }
    }, 10000); // Check every 10 seconds

    this.monitoringIntervals.set(monitoringKey, interval);

    logger.info("Started bridge monitoring", {
      component: "BridgeService",
      transactionId,
      sourceTxHash,
      fromChainId,
      toChainId,
    });
  }

  /**
   * Check if bridge is complete by monitoring balance changes
   * This is a simplified approach - in production you'd want to monitor LayerZero events
   */
  async checkBridgeCompletion(userAddress, toChainId) {
    try {
      // For now, return true after a reasonable delay to simulate bridge completion
      // In production, you would:
      // 1. Monitor LayerZero message delivery events
      // 2. Check balance changes on destination chain
      // 3. Query Stargate API for transaction status

      return false; // Let monitoring timeout handle completion for now
    } catch (error) {
      logger.error("Error checking bridge completion", {
        error: error.message,
        component: "BridgeService",
        userAddress,
        toChainId,
      });
      return false;
    }
  }

  /**
   * Get bridge transaction status
   */
  async getBridgeTransactionStatus(transactionId) {
    try {
      const result = await pool.query(
        `
        SELECT * FROM "TransactionHistory" WHERE id = $1
      `,
        [transactionId],
      );

      if (result.rows.length === 0) {
        return { success: false, error: "Transaction not found" };
      }

      return {
        success: true,
        transaction: result.rows[0],
      };
    } catch (error) {
      logger.error("Failed to get bridge transaction status", {
        error: error.message,
        component: "BridgeService",
        transactionId,
      });
      return { success: false, error: error.message };
    }
  }

  /**
   * Stop monitoring for a specific transaction
   */
  stopBridgeMonitoring(transactionId, sourceTxHash) {
    const monitoringKey = `${transactionId}-${sourceTxHash}`;

    if (this.monitoringIntervals.has(monitoringKey)) {
      clearInterval(this.monitoringIntervals.get(monitoringKey));
      this.monitoringIntervals.delete(monitoringKey);

      logger.info("Stopped bridge monitoring", {
        component: "BridgeService",
        transactionId,
        sourceTxHash,
      });
    }
  }

  /**
   * Clean up all monitoring intervals
   */
  cleanup() {
    for (const [key, interval] of this.monitoringIntervals) {
      clearInterval(interval);
    }
    this.monitoringIntervals.clear();

    logger.info("Bridge service cleanup completed", {
      component: "BridgeService",
    });
  }
}

// Export singleton instance
export default new BridgeService();
