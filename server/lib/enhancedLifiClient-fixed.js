import {
  EVM,
  createConfig,
  executeRoute,
  getQuote,
  getRoutes,
} from "@lifi/sdk";
import "dotenv/config";
import { createPublicClient, createWalletClient, http } from "viem";
import { toAccount } from "viem/accounts";
import {
  arbitrum,
  avalanche,
  base,
  baseSepolia,
  mainnet,
  optimism,
} from "viem/chains";

import cdpWalletService from "../services/cdpWalletService.js";
import { logger } from "./cloudwatch-logger.js";

/**
 * Enhanced LiFi SDK client with CDP wallet integration using Viem
 * Provides optimal routing for ERC-20 token swaps with proper wallet execution
 */
class EnhancedLiFiClient {
  constructor() {
    // Supported chains with their Viem chain configurations
    this.chainConfigs = {
      1: mainnet,
      42161: arbitrum,
      10: optimism,
      8453: base,
      43114: avalanche,
    };

    this.supportedChains = Object.keys(this.chainConfigs).map(Number);
    this.initialized = false;
    this.integrator = process.env.LIFI_INTEGRATOR || "ai-pitchroom2";
    this.apiKey = process.env.LIFI_API_KEY;
    this.isTestnet = process.env.CDP_WALLET_NETWORK === "base-sepolia";

    // RPC URLs configuration
    this.rpcUrls = {
      1: process.env.ETHEREUM_RPC_URL || "https://eth.llamarpc.com",
      42161: process.env.ARBITRUM_RPC_URL || "https://arbitrum.llamarpc.com",
      10: process.env.OPTIMISM_RPC_URL || "https://optimism.llamarpc.com",
      8453: process.env.BASE_RPC_URL || "https://base.llamarpc.com",
      43114: process.env.AVALANCHE_RPC_URL || "https://avalanche.llamarpc.com",
    };
  }

  /**
   * Initialize the enhanced LiFi SDK client with CDP wallet integration
   */
  async initialize() {
    try {
      if (!this.apiKey) {
        logger.warn("LiFi API key not configured - using public rate limits", {
          component: "EnhancedLiFiClient",
        });
      }

      // Initialize CDP wallet service
      await cdpWalletService.initialize();

      // Configure LiFi SDK with EVM provider for CDP wallet integration
      createConfig({
        integrator: this.integrator,
        apiKey: this.apiKey,
        rpcUrls: this.rpcUrls,
        providers: [
          EVM({
            getWalletClient: this.getWalletClient.bind(this),
            switchChain: this.switchChain.bind(this),
          }),
        ],
      });

      this.initialized = true;
      logger.info("Enhanced LiFi SDK client initialized successfully", {
        component: "EnhancedLiFiClient",
        supportedChains: this.supportedChains,
        integrator: this.integrator,
        hasApiKey: !!this.apiKey,
        testnet: this.isTestnet,
      });
    } catch (error) {
      logger.error("Failed to initialize enhanced LiFi SDK client", {
        error: error.message,
        component: "EnhancedLiFiClient",
      });
      throw error;
    }
  }

  /**
   * Get wallet client for a specific user and chain
   */
  async getWalletClient(chainId, userId) {
    try {
      if (!userId) {
        throw new Error("User ID is required to get CDP wallet client");
      }

      // Get CDP wallet for user
      const walletInfo = await cdpWalletService.getWalletForUser(userId);
      if (!walletInfo) {
        throw new Error(`CDP wallet not found for user ${userId}`);
      }

      // If we're on the same chain as the CDP wallet, use its wallet client
      const cdpChainId = walletInfo.isTestnet ? 84532 : 8453; // Base Sepolia : Base Mainnet

      if (chainId === cdpChainId && walletInfo.walletClient) {
        logger.debug("Using existing CDP wallet client", {
          component: "EnhancedLiFiClient",
          userId,
          chainId,
          walletAddress: walletInfo.viemAddress,
          chain: walletInfo.chain,
        });
        return walletInfo.walletClient;
      }

      // For other chains, create a new wallet client with the same account
      const chain = this.chainConfigs[chainId] || this.chainConfigs[8453];
      const rpcUrl = this.rpcUrls[chainId] || this.rpcUrls[8453];

      const walletClient = createWalletClient({
        account: walletInfo.viemAccount,
        chain: chain,
        transport: http(rpcUrl),
      });

      logger.debug("Created cross-chain wallet client for CDP wallet", {
        component: "EnhancedLiFiClient",
        userId,
        chainId,
        walletAddress: walletInfo.viemAddress,
        chain: chain.name,
      });

      return walletClient;
    } catch (error) {
      logger.error("Failed to get CDP wallet client", {
        error: error.message,
        component: "EnhancedLiFiClient",
        userId,
        chainId,
      });
      throw error;
    }
  }

  /**
   * Switch chain for CDP wallet client
   */
  async switchChain(chainId, userId) {
    try {
      logger.debug("Switching chain for CDP wallet", {
        component: "EnhancedLiFiClient",
        chainId,
        userId,
      });

      // Get new wallet client for the target chain
      const walletClient = await this.getWalletClient(chainId, userId);

      return walletClient;
    } catch (error) {
      logger.error("Failed to switch chain for CDP wallet", {
        error: error.message,
        component: "EnhancedLiFiClient",
        chainId,
        userId,
      });
      throw error;
    }
  }

  /**
   * Ensure client is initialized before operations
   */
  async ensureInitialized() {
    if (!this.initialized) {
      await this.initialize();
    }
  }

  /**
   * Get a quote for token swap with CDP wallet context
   */
  async getQuote(params) {
    await this.ensureInitialized();

    const {
      fromChainId,
      toChainId,
      fromTokenAddress,
      toTokenAddress,
      fromAmount,
      fromAddress,
      slippage = 0.03,
    } = params;

    try {
      logger.info("Requesting LiFi quote with CDP wallet integration", {
        component: "EnhancedLiFiClient",
        fromChainId,
        toChainId,
        fromTokenAddress,
        toTokenAddress,
        fromAmount,
        fromAddress,
        slippage,
      });

      const quoteParams = {
        fromChain: fromChainId,
        toChain: toChainId,
        fromToken: fromTokenAddress,
        toToken: toTokenAddress,
        fromAmount: fromAmount.toString(),
        fromAddress: fromAddress,
        slippage,
        allowBridges: [], // Disable bridges - use Stargate for bridging
        fee: "0", // Set fee to 0
      };

      const quote = await getQuote(quoteParams);

      logger.info("LiFi quote received successfully", {
        component: "EnhancedLiFiClient",
        quoteId: quote.id,
        fromAmount: quote.estimate.fromAmount,
        toAmount: quote.estimate.toAmount,
        gasEstimate: quote.estimate.gasCosts?.[0]?.estimate,
        executionDuration: quote.estimate.executionDuration,
        toolName: quote.toolDetails?.name,
      });

      return {
        success: true,
        data: {
          route: quote, // The entire quote IS the route for executeRoute
          outputAmount: quote.estimate.toAmount,
          gasEstimate: quote.estimate.gasCosts?.[0]?.estimate || "0",
          executionTime: quote.estimate.executionDuration || 30,
          priceImpact: quote.estimate.priceImpact,
          toolDetails: quote.toolDetails,
          quoteId: quote.id,
        },
      };
    } catch (error) {
      logger.error("Failed to get LiFi quote", {
        error: error.message,
        component: "EnhancedLiFiClient",
        fromChainId,
        toChainId,
        fromTokenAddress,
        toTokenAddress,
      });

      return {
        success: false,
        error: error.message,
        details: error.response?.data || error,
      };
    }
  }

  /**
   * Execute a route using CDP wallet directly with Viem - handles multiple steps
   */
  async executeRoute(route, userId, updateCallback) {
    await this.ensureInitialized();

    try {
      logger.info("Executing LiFi route with CDP wallet via Viem", {
        component: "EnhancedLiFiClient",
        routeId: route.id,
        userId,
        routeStructure: {
          fromChainId: route.action.fromChainId,
          toChainId: route.action.toChainId,
          fromAmount: route.action.fromAmount,
          toAmount: route.estimate?.toAmount,
          hasIncludedSteps: !!route.includedSteps,
          stepsCount: route.includedSteps?.length,
          tool: route.tool,
        },
      });

      // Get CDP wallet for the user
      const walletInfo = await cdpWalletService.getWalletForUser(userId);
      if (!walletInfo) {
        throw new Error(`CDP wallet not found for user ${userId}`);
      }

      // Get the appropriate wallet client for the chain
      const cdpChainId = walletInfo.isTestnet ? 84532 : 8453; // Base Sepolia : Base Mainnet
      let walletClient;

      if (route.action.fromChainId === cdpChainId) {
        // Use the CDP wallet client directly for Base transactions
        walletClient = walletInfo.walletClient;
        logger.debug("Using CDP native wallet client for Base chain", {
          component: "EnhancedLiFiClient",
          routeId: route.id,
          userId,
          chainId: cdpChainId,
          address: walletInfo.viemAddress,
        });
      } else {
        // Create cross-chain wallet client for other chains
        const targetChain =
          this.chainConfigs[route.action.fromChainId] ||
          this.chainConfigs[8453];
        const targetRpcUrl =
          this.rpcUrls[route.action.fromChainId] || this.rpcUrls[8453];

        const crossChainClient = await cdpWalletService.getWalletClientForChain(
          userId,
          route.action.fromChainId,
          targetChain,
          targetRpcUrl,
        );
        walletClient = crossChainClient.walletClient;

        logger.debug("Using cross-chain CDP wallet client", {
          component: "EnhancedLiFiClient",
          routeId: route.id,
          userId,
          fromChain: route.action.fromChainId,
          targetChain: targetChain.name,
          address: walletInfo.viemAddress,
        });
      }

      // Execute all steps in the route (approvals + swaps)
      const steps = route.includedSteps || [];
      const executionResults = [];

      logger.info("Executing multi-step LiFi route", {
        component: "EnhancedLiFiClient",
        routeId: route.id,
        userId,
        totalSteps: steps.length,
      });

      for (let i = 0; i < steps.length; i++) {
        const step = steps[i];
        logger.info(`Executing step ${i + 1}/${steps.length}`, {
          component: "EnhancedLiFiClient",
          routeId: route.id,
          userId,
          stepId: step.id,
          stepType: step.type,
          toolKey: step.toolDetails?.key,
        });

        // Get transaction request for this step
        let txRequest;

        if (step.transactionRequest) {
          txRequest = step.transactionRequest;
          logger.debug("Using existing transaction request from step", {
            component: "EnhancedLiFiClient",
            routeId: route.id,
            userId,
            stepIndex: i,
          });
        } else {
          // Get step transaction from LiFi SDK
          const { getStepTransaction } = await import("@lifi/sdk");
          const stepWithTransaction = await getStepTransaction(step);
          txRequest = stepWithTransaction.transactionRequest;
          logger.debug("Retrieved transaction request via getStepTransaction", {
            component: "EnhancedLiFiClient",
            routeId: route.id,
            userId,
            stepIndex: i,
          });
        }

        if (!txRequest) {
          throw new Error(
            `Could not retrieve transaction request for step ${i + 1}`,
          );
        }

        logger.debug("Extracted transaction request from step", {
          component: "EnhancedLiFiClient",
          routeId: route.id,
          userId,
          stepIndex: i,
          to: txRequest.to,
          value: txRequest.value,
          dataLength: txRequest.data?.length || 0,
          gasLimit: txRequest.gasLimit,
          gasPrice: txRequest.gasPrice,
        });

        // Execute the transaction directly using Viem
        logger.info(
          `Executing step ${i + 1} transaction via CDP Viem wallet client`,
          {
            component: "EnhancedLiFiClient",
            routeId: route.id,
            userId,
            stepIndex: i,
            to: txRequest.to,
            value: txRequest.value,
          },
        );

        // Prepare transaction parameters - handle both legacy and EIP-1559 formats
        let transactionParams = {
          account: walletInfo.viemAccount,
          to: txRequest.to,
          value: BigInt(txRequest.value || "0"),
          data: txRequest.data,
        };

        // Handle gas parameters - prioritize EIP-1559 format
        if (txRequest.maxFeePerGas || txRequest.maxPriorityFeePerGas) {
          // EIP-1559 transaction
          transactionParams.gas = BigInt(txRequest.gasLimit || "0");
          if (txRequest.maxFeePerGas) {
            transactionParams.maxFeePerGas = BigInt(txRequest.maxFeePerGas);
          }
          if (txRequest.maxPriorityFeePerGas) {
            transactionParams.maxPriorityFeePerGas = BigInt(
              txRequest.maxPriorityFeePerGas,
            );
          }
          logger.debug("Using EIP-1559 transaction format", {
            component: "EnhancedLiFiClient",
            routeId: route.id,
            stepIndex: i,
            maxFeePerGas: txRequest.maxFeePerGas,
            maxPriorityFeePerGas: txRequest.maxPriorityFeePerGas,
          });
        } else if (txRequest.gasPrice) {
          // Legacy transaction format - convert to EIP-1559
          const gasPrice = BigInt(txRequest.gasPrice);
          transactionParams.gas = BigInt(txRequest.gasLimit || "0");
          transactionParams.maxFeePerGas = gasPrice;
          transactionParams.maxPriorityFeePerGas = gasPrice;
          logger.debug("Converting legacy transaction to EIP-1559 format", {
            component: "EnhancedLiFiClient",
            routeId: route.id,
            stepIndex: i,
            gasPrice: txRequest.gasPrice,
          });
        } else {
          // Let Viem estimate gas parameters
          transactionParams.gas = BigInt(txRequest.gasLimit || "0");
          logger.debug("Using gas estimation for transaction", {
            component: "EnhancedLiFiClient",
            routeId: route.id,
            stepIndex: i,
          });
        }

        const transactionHash =
          await walletClient.sendTransaction(transactionParams);

        logger.info(`Step ${i + 1} executed successfully via CDP Viem client`, {
          component: "EnhancedLiFiClient",
          routeId: route.id,
          userId,
          stepIndex: i,
          transactionHash,
        });

        executionResults.push({
          stepIndex: i,
          stepId: step.id,
          transactionHash,
          status: "DONE",
        });

        // Call update callback if provided
        if (updateCallback) {
          updateCallback({
            ...route,
            status: i === steps.length - 1 ? "DONE" : "PENDING",
            includedSteps: route.includedSteps?.map((s, idx) => ({
              ...s,
              execution:
                idx <= i
                  ? [
                      {
                        txHash:
                          idx === i
                            ? transactionHash
                            : executionResults[idx]?.transactionHash,
                        status: "DONE",
                      },
                    ]
                  : [],
            })),
          });
        }

        // Add delay between steps for blockchain confirmation
        if (i < steps.length - 1) {
          logger.debug("Waiting before next step execution", {
            component: "EnhancedLiFiClient",
            routeId: route.id,
            userId,
            stepIndex: i,
          });
          await new Promise((resolve) => setTimeout(resolve, 2000));
        }
      }

      logger.info("All steps executed successfully via CDP Viem client", {
        component: "EnhancedLiFiClient",
        routeId: route.id,
        userId,
        totalSteps: steps.length,
        executionResults: executionResults.map((r) => ({
          stepIndex: r.stepIndex,
          transactionHash: r.transactionHash,
        })),
      });

      return {
        success: true,
        result: {
          ...route,
          status: "DONE",
          includedSteps: route.includedSteps?.map((step, idx) => ({
            ...step,
            execution: [
              {
                txHash: executionResults[idx]?.transactionHash,
                status: "DONE",
              },
            ],
          })),
        },
        transactionHash:
          executionResults[executionResults.length - 1]?.transactionHash, // Last transaction hash
        executionResults,
        status: "DONE",
      };
    } catch (error) {
      logger.error("Failed to execute LiFi route via CDP Viem client", {
        error: error.message,
        component: "EnhancedLiFiClient",
        routeId: route.id,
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
   * Get routes for token swap with CDP wallet context
   */
  async getRoutes(params) {
    await this.ensureInitialized();

    try {
      logger.info("Requesting LiFi routes", {
        component: "EnhancedLiFiClient",
        params,
      });

      const routes = await getRoutes(params);

      return {
        success: true,
        data: routes,
      };
    } catch (error) {
      logger.error("Failed to get LiFi routes", {
        error: error.message,
        component: "EnhancedLiFiClient",
        params,
      });

      return {
        success: false,
        error: error.message,
      };
    }
  }

  /**
   * Create a public client for reading blockchain data
   */
  createPublicClient(chainId) {
    const chain = this.chainConfigs[chainId] || this.chainConfigs[8453];
    const rpcUrl = this.rpcUrls[chainId] || this.rpcUrls[8453];

    return createPublicClient({
      chain: chain,
      transport: http(rpcUrl),
    });
  }

  /**
   * Get supported chains
   */
  getSupportedChains() {
    return this.supportedChains;
  }

  /**
   * Check if a chain is supported
   */
  isChainSupported(chainId) {
    return this.supportedChains.includes(chainId);
  }
}

// Export singleton instance
export default new EnhancedLiFiClient();
