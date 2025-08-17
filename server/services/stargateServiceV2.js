import axios from "axios";
import "dotenv/config";
import { createPublicClient, formatUnits, http, parseUnits } from "viem";
import { arbitrum, avalanche, base, mainnet, optimism } from "viem/chains";

import { logger } from "../lib/cloudwatch-logger.js";
import cdpWalletService from "./cdpWalletService.js";

/**
 * Stargate Bridge Service v2 - Using official Stargate API
 * Provides bridging functionality across supported chains using Stargate v2 API
 */
class StargateServiceV2 {
  constructor() {
    this.initialized = false;

    // Stargate v2 API configuration
    this.API_BASE = "https://stargate.finance/api/v1";

    // Chain configurations with Stargate v2 chain keys and contract addresses
    this.chainConfigs = {
      1: {
        name: "Ethereum",
        key: "ethereum",
        chain: mainnet,
        usdcAddress: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
        rpcUrl: process.env.ETHEREUM_RPC_URL || "https://eth.llamarpc.com",
      },
      42161: {
        name: "Arbitrum",
        key: "arbitrum",
        chain: arbitrum,
        usdcAddress: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
        rpcUrl: process.env.ARBITRUM_RPC_URL || "https://arbitrum.llamarpc.com",
      },
      10: {
        name: "Optimism",
        key: "optimism",
        chain: optimism,
        usdcAddress: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85",
        rpcUrl: process.env.OPTIMISM_RPC_URL || "https://optimism.llamarpc.com",
      },
      8453: {
        name: "Base",
        key: "base",
        chain: base,
        usdcAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        rpcUrl: process.env.BASE_RPC_URL || "https://base.llamarpc.com",
      },
      43114: {
        name: "Avalanche",
        key: "avalanche",
        chain: avalanche,
        usdcAddress: "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E",
        rpcUrl:
          process.env.AVALANCHE_RPC_URL || "https://avalanche.llamarpc.com",
      },
      137: {
        name: "Polygon",
        key: "polygon",
        chain: { id: 137, name: "Polygon" },
        usdcAddress: "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359",
        rpcUrl: process.env.POLYGON_RPC_URL || "https://polygon.llamarpc.com",
      },
    };

    // Create public clients for each chain
    this.publicClients = {};
  }

  /**
   * Initialize the Stargate service
   */
  async initialize() {
    try {
      // Initialize CDP wallet service first
      await cdpWalletService.initialize();

      // Initialize public clients for each supported chain
      for (const [chainId, config] of Object.entries(this.chainConfigs)) {
        this.publicClients[chainId] = createPublicClient({
          chain: config.chain,
          transport: http(config.rpcUrl),
        });
      }

      this.initialized = true;

      logger.info("Stargate v2 service initialized successfully", {
        component: "StargateServiceV2",
        supportedChains: Object.keys(this.chainConfigs).map((id) =>
          parseInt(id),
        ),
      });
    } catch (error) {
      logger.error("Failed to initialize Stargate v2 service", {
        error: error.message,
        component: "StargateServiceV2",
      });
      throw error;
    }
  }

  /**
   * Get bridge quote using Stargate v2 API
   */
  async getBridgeQuote(fromChainId, toChainId, amount, userAddress) {
    try {
      if (!this.initialized) {
        await this.initialize();
      }

      const fromConfig = this.chainConfigs[fromChainId];
      const toConfig = this.chainConfigs[toChainId];

      if (!fromConfig || !toConfig) {
        throw new Error(
          `Unsupported chain pair: ${fromChainId} -> ${toChainId}`,
        );
      }

      // Convert amount to token units (USDC has 6 decimals)
      const amountInUnits = parseUnits(amount.toString(), 6);

      // Calculate minimum amount (allowing up to 10% slippage for bridge transactions)
      const minAmountOut = (amountInUnits * BigInt(9000)) / BigInt(10000); // 90% of desired amount

      logger.info("Requesting Stargate v2 bridge quote", {
        component: "StargateServiceV2",
        fromChain: fromConfig.name,
        toChain: toConfig.name,
        amount,
        userAddress,
      });

      // Call Stargate v2 API for quotes
      const response = await axios.get(`${this.API_BASE}/quotes`, {
        params: {
          srcToken: fromConfig.usdcAddress,
          dstToken: toConfig.usdcAddress,
          srcAddress: userAddress,
          dstAddress: userAddress,
          srcChainKey: fromConfig.key,
          dstChainKey: toConfig.key,
          srcAmount: amountInUnits.toString(),
          dstAmountMin: minAmountOut.toString(),
        },
        timeout: 10000,
      });

      if (
        !response.data ||
        !response.data.quotes ||
        response.data.quotes.length === 0
      ) {
        throw new Error("No bridge quotes available");
      }

      // Get the best quote (first one is usually optimal - "taxi" is faster)
      const bestQuote = response.data.quotes[0];

      // Parse amounts from the API response
      const inputAmount = BigInt(bestQuote.srcAmount || amountInUnits);
      const outputAmount = BigInt(bestQuote.dstAmount || minAmountOut);
      const bridgeFee = inputAmount - outputAmount;

      // Extract native gas fee from fees array
      let totalGasFee = BigInt(0);
      if (bestQuote.fees) {
        for (const fee of bestQuote.fees) {
          if (fee.type === "message" && fee.chainKey === fromConfig.key) {
            totalGasFee += BigInt(fee.amount);
          }
        }
      }

      const quote = {
        inputAmount: inputAmount.toString(),
        outputAmount: outputAmount.toString(),
        bridgeFee: bridgeFee.toString(),
        gasFee: totalGasFee.toString(),
        totalFee: (bridgeFee + totalGasFee).toString(),
        estimatedTime: `${bestQuote.duration?.estimated || 20} seconds`,
        route: bestQuote.route || "stargate/v2",
        steps: bestQuote.steps || [],
        routeType: bestQuote.route || "StargateV2",
        rawQuote: bestQuote, // Include full quote for debugging
      };

      logger.info("Stargate v2 bridge quote generated successfully", {
        component: "StargateServiceV2",
        fromChain: fromConfig.name,
        toChain: toConfig.name,
        inputAmount: formatUnits(inputAmount, 6),
        outputAmount: formatUnits(outputAmount, 6),
        bridgeFee: formatUnits(bridgeFee, 6),
        routeType: quote.routeType,
        stepsCount: quote.steps.length,
      });

      return {
        success: true,
        quote,
      };
    } catch (error) {
      logger.error("Failed to get Stargate v2 bridge quote", {
        error: error.message,
        component: "StargateServiceV2",
        fromChainId,
        toChainId,
        amount,
        userAddress,
      });

      return {
        success: false,
        error: error.message,
        details: error.response?.data || error,
      };
    }
  }

  /**
   * Execute bridge transaction using Stargate v2 API executable steps
   * Uses CDP wallet service with viem integration following tokenPurchaseService pattern
   */
  async executeBridge(quoteResponse, userId) {
    try {
      // Extract quote from response wrapper
      const quote = quoteResponse.success ? quoteResponse.quote : quoteResponse;

      // Debug logging to see quote structure
      console.log("🔍 DEBUGGING QUOTE STRUCTURE:");
      console.log("Quote keys:", Object.keys(quote));
      console.log("Quote.steps:", quote.steps);
      console.log(
        "Quote.rawQuote:",
        quote.rawQuote ? Object.keys(quote.rawQuote) : "No rawQuote",
      );
      if (quote.rawQuote && quote.rawQuote.steps) {
        console.log("Quote.rawQuote.steps:", quote.rawQuote.steps);
      }

      // Try different possible locations for steps
      let steps = quote.steps;
      if (!steps || steps.length === 0) {
        steps = quote.rawQuote?.steps;
      }
      if (!steps || steps.length === 0) {
        steps = quote.rawQuote?.route?.steps;
      }

      console.log("🔍 Final steps to execute:", steps);

      if (!steps || steps.length === 0) {
        throw new Error("No executable steps found in quote");
      }

      // Get CDP wallet info using the same pattern as tokenPurchaseService
      const walletInfo = await cdpWalletService.getWalletForUser(userId);
      if (!walletInfo) {
        throw new Error(`CDP wallet not found for user ${userId}`);
      }

      const walletAddress = walletInfo.viemAddress;

      logger.info("Executing Stargate v2 bridge transaction", {
        component: "StargateServiceV2",
        stepsCount: steps.length,
        walletAddress,
        userId,
      });

      const results = [];

      // Execute each step in sequence using CDP wallet client
      for (let i = 0; i < steps.length; i++) {
        const step = steps[i];

        logger.info(`Executing bridge step ${i + 1}/${steps.length}`, {
          component: "StargateServiceV2",
          stepType: step.type,
          chainKey: step.chainKey,
          userId,
        });

        // Get chain ID from step context - derive from chainKey or fallback
        let chainId;
        if (step.chainKey) {
          // Find chainId by matching chainKey in our configurations
          chainId = Object.keys(this.chainConfigs).find(
            (id) => this.chainConfigs[id].key === step.chainKey
          );
          chainId = parseInt(chainId);
        } else {
          // Fallback: use Base as default (this shouldn't happen)
          chainId = 8453;
        }

        if (!chainId) {
          throw new Error(`Unknown chain key: ${step.chainKey}`);
        }

        console.log(`🔗 Using chain ID ${chainId} (${this.chainConfigs[chainId]?.name}) for step ${i + 1}`);

        // Get wallet client for the chain following bridgeService pattern
        const walletClient = await this.getWalletClientForChain(
          userId,
          chainId,
        );

        // Prepare transaction data
        const txData = {
          to: step.transaction.to,
          data: step.transaction.data,
        };

        // Add value if present (for LayerZero fees)
        if (step.transaction.value && step.transaction.value !== "0") {
          txData.value = BigInt(step.transaction.value);
        }

        // Execute transaction using viem wallet client
        const txHash = await walletClient.sendTransaction(txData);

        if (!txHash) {
          throw new Error(`Transaction execution failed for step ${i + 1}`);
        }

        // Get public client to wait for confirmation
        const publicClient = this.publicClients[chainId];

        logger.info(`Waiting for step ${i + 1} confirmation`, {
          component: "StargateServiceV2",
          txHash,
          stepType: step.type,
        });

        // Wait for transaction confirmation
        const receipt = await publicClient.waitForTransactionReceipt({
          hash: txHash,
          timeout: 60000,
        });

        results.push({
          step: i + 1,
          type: step.type,
          chainKey: step.chainKey,
          txHash,
          status: receipt.status === "success" ? "success" : "failed",
          gasUsed: receipt.gasUsed.toString(),
        });

        logger.info(`Bridge step ${i + 1} completed`, {
          component: "StargateServiceV2",
          txHash,
          stepType: step.type,
          status: receipt.status,
          gasUsed: receipt.gasUsed.toString(),
        });

        // Add delay between transactions for proper sequencing
        if (i < steps.length - 1) {
          console.log("⏳ Waiting 3 seconds before next step...");
          await new Promise((resolve) => setTimeout(resolve, 3000));
        }
      }

      logger.info("Stargate v2 bridge transaction completed successfully", {
        component: "StargateServiceV2",
        totalSteps: results.length,
        finalTxHash: results[results.length - 1]?.txHash,
        userId,
      });

      return {
        success: true,
        results,
        finalTxHash: results[results.length - 1]?.txHash,
      };
    } catch (error) {
      logger.error("Failed to execute Stargate v2 bridge transaction", {
        error: error.message,
        component: "StargateServiceV2",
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
   * Get wallet client for specific chain using CDP wallet service
   * Following the same pattern as bridgeService.js
   */
  async getWalletClientForChain(userId, chainId) {
    const walletInfo = await cdpWalletService.getWalletForUser(userId);
    if (!walletInfo) {
      throw new Error(`CDP wallet not found for user ${userId}`);
    }

    // Check if this is the native CDP chain (Base)
    const cdpChainId = 8453; // Base
    if (chainId === cdpChainId && walletInfo.walletClient) {
      return walletInfo.walletClient;
    }

    // Get cross-chain wallet client
    const crossChainClient = await cdpWalletService.getWalletClientForChain(
      userId,
      chainId,
      this.chainConfigs[chainId]?.chain,
      this.chainConfigs[chainId]?.rpcUrl,
    );

    return crossChainClient.walletClient;
  }

  /**
   * Get estimated bridge time between chains
   */
  getEstimatedBridgeTime(fromChainId, toChainId) {
    // Base estimates in minutes (conservative)
    const baseTime = 15; // LayerZero base confirmation time

    // Chain-specific adjustments
    const chainDelays = {
      1: 5, // Ethereum - slower finality
      42161: 2, // Arbitrum - faster
      10: 2, // Optimism - faster
      8453: 1, // Base - fastest
      43114: 3, // Avalanche - moderate
      137: 2, // Polygon - faster
    };

    const fromDelay = chainDelays[fromChainId] || 3;
    const toDelay = chainDelays[toChainId] || 3;

    return `${baseTime + fromDelay + toDelay} minutes`;
  }

  /**
   * Get supported chains
   */
  getSupportedChains() {
    return Object.keys(this.chainConfigs).map((id) => parseInt(id));
  }

  /**
   * Check if chain is supported
   */
  isChainSupported(chainId) {
    return chainId in this.chainConfigs;
  }

  /**
   * Get chain configuration
   */
  getChainConfig(chainId) {
    return this.chainConfigs[chainId];
  }
}

export default StargateServiceV2;
