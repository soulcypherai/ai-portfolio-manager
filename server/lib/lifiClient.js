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

// ERC-20 ABI for approval operations
const ERC20_ABI = [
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
];

/**
 * LiFi SDK client with CDP wallet integration using Viem
 * Provides optimal routing for ERC-20 token swaps with proper wallet execution
 * Consolidated from basic LiFi client and enhanced CDP integration
 */
class LiFiClient {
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
   * Initialize the LiFi SDK client with CDP wallet integration
   */
  async initialize() {
    try {
      if (!this.apiKey) {
        logger.warn("LiFi API key not configured - using public rate limits", {
          component: "LiFiClient",
        });
      }

      // Initialize CDP wallet service
      await cdpWalletService.initialize();

      // Configure LiFi SDK with EVM provider for CDP wallet integration
      createConfig({
        integrator: this.integrator,
        apiKey: this.apiKey,
        providers: [
          EVM({
            getWalletClient: this.getWalletClient.bind(this),
            switchChain: this.switchChain.bind(this),
          }),
        ],
      });

      this.initialized = true;
      logger.info("LiFi SDK client initialized successfully", {
        component: "LiFiClient",
        supportedChains: this.supportedChains,
        integrator: this.integrator,
        hasApiKey: !!this.apiKey,
        testnet: this.isTestnet,
      });
    } catch (error) {
      logger.error("Failed to initialize LiFi SDK client", {
        error: error.message,
        component: "LiFiClient",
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
          component: "LiFiClient",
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
        component: "LiFiClient",
        userId,
        chainId,
        walletAddress: walletInfo.viemAddress,
        chain: chain.name,
      });

      return walletClient;
    } catch (error) {
      logger.error("Failed to get CDP wallet client", {
        error: error.message,
        component: "LiFiClient",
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
        component: "LiFiClient",
        chainId,
        userId,
      });

      // Get new wallet client for the target chain
      const walletClient = await this.getWalletClient(chainId, userId);

      return walletClient;
    } catch (error) {
      logger.error("Failed to switch chain for CDP wallet", {
        error: error.message,
        component: "LiFiClient",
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
      slippage = 0.10, // Default to 10% for bot transactions
    } = params;

    try {
      logger.info("Requesting LiFi quote with CDP wallet integration", {
        component: "LiFiClient",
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
        component: "LiFiClient",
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
        component: "LiFiClient",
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
   * Check token approval for a spender
   */
  async checkTokenApproval(
    tokenAddress,
    ownerAddress,
    spenderAddress,
    chainId,
  ) {
    try {
      const publicClient = this.createPublicClient(chainId);

      const allowance = await publicClient.readContract({
        address: tokenAddress,
        abi: ERC20_ABI,
        functionName: "allowance",
        args: [ownerAddress, spenderAddress],
      });

      logger.debug("Token approval checked", {
        component: "LiFiClient",
        tokenAddress,
        ownerAddress,
        spenderAddress,
        allowance: allowance.toString(),
        chainId,
      });

      return allowance;
    } catch (error) {
      logger.error("Failed to check token approval", {
        error: error.message,
        component: "LiFiClient",
        tokenAddress,
        ownerAddress,
        spenderAddress,
        chainId,
      });
      throw error;
    }
  }

  /**
   * Approve token spending with max allowance
   */
  async approveToken(tokenAddress, spenderAddress, walletClient, userAddress) {
    try {
      // Use max uint256 for unlimited approval
      const maxApproval = BigInt(
        "0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
      );

      logger.info("Approving token spending with max allowance", {
        component: "LiFiClient",
        tokenAddress,
        spenderAddress,
        userAddress,
        maxApproval: maxApproval.toString(),
      });

      const hash = await walletClient.writeContract({
        address: tokenAddress,
        abi: ERC20_ABI,
        functionName: "approve",
        args: [spenderAddress, maxApproval],
      });

      logger.info("Token approval transaction sent", {
        component: "LiFiClient",
        tokenAddress,
        spenderAddress,
        userAddress,
        transactionHash: hash,
      });

      return hash;
    } catch (error) {
      logger.error("Failed to approve token", {
        error: error.message,
        component: "LiFiClient",
        tokenAddress,
        spenderAddress,
        userAddress,
      });
      throw error;
    }
  }

  /**
   * Execute a route using CDP wallet directly with Viem - handles multiple steps
   */
  async executeRoute(route, userId, updateCallback) {
    await this.ensureInitialized();

    try {
      logger.info("Executing LiFi route with CDP wallet via Viem", {
        component: "LiFiClient",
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
          component: "LiFiClient",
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
          component: "LiFiClient",
          routeId: route.id,
          userId,
          fromChain: route.action.fromChainId,
          targetChain: targetChain.name,
          address: walletInfo.viemAddress,
        });
      }

      // Use the route-level transaction request which contains the complete transaction
      // including all steps (approvals + swaps) combined into a single transaction
      if (!route.transactionRequest) {
        throw new Error("Route does not contain transaction request data");
      }

      const txRequest = route.transactionRequest;
      logger.debug("Using route-level transaction request", {
        component: "LiFiClient",
        routeId: route.id,
        userId,
        to: txRequest.to,
        value: txRequest.value,
        dataLength: txRequest.data?.length || 0,
        gasLimit: txRequest.gasLimit,
        gasPrice: txRequest.gasPrice,
      });

      // Check and handle token approval before swap execution
      const fromToken = route.action.fromToken;
      const fromAddress = route.action.fromAddress;
      const spenderAddress = txRequest.to; // The contract we're sending the transaction to

      // Only check approval for ERC-20 tokens (not ETH)
      if (
        fromToken.address !== "0x0000000000000000000000000000000000000000" &&
        fromToken.address !== "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE"
      ) {
        logger.info("Checking token approval before swap", {
          component: "LiFiClient",
          routeId: route.id,
          userId,
          tokenAddress: fromToken.address,
          fromAddress,
          spenderAddress,
          requiredAmount: route.action.fromAmount,
        });

        try {
          // Check current allowance
          const currentAllowance = await this.checkTokenApproval(
            fromToken.address,
            fromAddress,
            spenderAddress,
            route.action.fromChainId,
          );

          const requiredAmount = BigInt(route.action.fromAmount);

          if (currentAllowance < requiredAmount) {
            logger.info(
              "Insufficient token approval - approving max allowance",
              {
                component: "LiFiClient",
                routeId: route.id,
                userId,
                tokenAddress: fromToken.address,
                currentAllowance: currentAllowance.toString(),
                requiredAmount: requiredAmount.toString(),
              },
            );

            // Approve with max allowance
            const approvalHash = await this.approveToken(
              fromToken.address,
              spenderAddress,
              walletClient,
              fromAddress,
            );

            logger.info("Token approval completed", {
              component: "LiFiClient",
              routeId: route.id,
              userId,
              tokenAddress: fromToken.address,
              approvalHash,
            });

            // Wait a moment for the approval to be mined
            logger.debug("Waiting for approval confirmation", {
              component: "LiFiClient",
              routeId: route.id,
              userId,
            });
            await new Promise((resolve) => setTimeout(resolve, 3000));
          } else {
            logger.info("Token approval sufficient - proceeding with swap", {
              component: "LiFiClient",
              routeId: route.id,
              userId,
              tokenAddress: fromToken.address,
              currentAllowance: currentAllowance.toString(),
              requiredAmount: requiredAmount.toString(),
            });
          }
        } catch (approvalError) {
          logger.error("Failed to handle token approval", {
            error: approvalError.message,
            component: "LiFiClient",
            routeId: route.id,
            userId,
            tokenAddress: fromToken.address,
          });
          throw new Error(`Token approval failed: ${approvalError.message}`);
        }
      } else {
        logger.debug("Skipping approval check for native token", {
          component: "LiFiClient",
          routeId: route.id,
          userId,
          tokenAddress: fromToken.address,
        });
      }

      // Execute the combined transaction directly using Viem
      logger.info("Executing combined transaction via CDP Viem wallet client", {
        component: "LiFiClient",
        routeId: route.id,
        userId,
        to: txRequest.to,
        value: txRequest.value,
      });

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
          component: "LiFiClient",
          routeId: route.id,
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
          component: "LiFiClient",
          routeId: route.id,
          gasPrice: txRequest.gasPrice,
        });
      } else {
        // Let Viem estimate gas parameters
        transactionParams.gas = BigInt(txRequest.gasLimit || "0");
        logger.debug("Using gas estimation for transaction", {
          component: "LiFiClient",
          routeId: route.id,
        });
      }

      const transactionHash =
        await walletClient.sendTransaction(transactionParams);

      logger.info(
        "Combined transaction executed successfully via CDP Viem client",
        {
          component: "LiFiClient",
          routeId: route.id,
          userId,
          transactionHash,
        },
      );

      // Call update callback if provided
      if (updateCallback) {
        updateCallback({
          ...route,
          status: "DONE",
          includedSteps: route.includedSteps?.map((step) => ({
            ...step,
            execution: [
              {
                txHash: transactionHash,
                status: "DONE",
              },
            ],
          })),
        });
      }

      return {
        success: true,
        result: {
          ...route,
          status: "DONE",
          includedSteps: route.includedSteps?.map((step) => ({
            ...step,
            execution: [
              {
                txHash: transactionHash,
                status: "DONE",
              },
            ],
          })),
        },
        transactionHash: transactionHash,
        status: "DONE",
      };
    } catch (error) {
      logger.error("Failed to execute LiFi route via CDP Viem client", {
        error: error.message,
        component: "LiFiClient",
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
        component: "LiFiClient",
        params,
      });

      const routeParams = {
        ...params,
        fee: "0", // Set fee to 0 as requested
      };

      const routes = await getRoutes(routeParams);

      return {
        success: true,
        data: routes.routes || routes,
      };
    } catch (error) {
      logger.error("Failed to get LiFi routes", {
        error: error.message,
        component: "LiFiClient",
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
   * Check if a token pair is supported for swapping
   */
  async validateTokenPair(
    fromChainId,
    toChainId,
    fromToken,
    toToken,
    fromAddress,
  ) {
    await this.ensureInitialized();

    try {
      // For Phase 4A, we only support same-chain swaps
      if (fromChainId !== toChainId) {
        return {
          supported: false,
          reason: "Cross-chain swaps not supported in Phase 4A",
        };
      }

      // Check if chain is supported
      if (!this.supportedChains.includes(fromChainId)) {
        return {
          supported: false,
          reason: `Chain ${fromChainId} not supported`,
        };
      }

      // Try to get a small test quote to validate the pair
      const testQuote = await this.getQuote({
        fromChainId,
        toChainId,
        fromTokenAddress: fromToken,
        toTokenAddress: toToken,
        fromAmount: "1000000", // 1 USDC in 6 decimals
        fromAddress:
          fromAddress || "0x0000000000000000000000000000000000000000", // Fallback address
      });

      return {
        supported: testQuote.success,
        reason: testQuote.success ? "Token pair supported" : testQuote.error,
      };
    } catch (error) {
      return {
        supported: false,
        reason: error.message,
      };
    }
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

  /**
   * Check if client is ready for operations
   */
  isReady() {
    return this.initialized;
  }
}

// Create singleton instance
const lifiClient = new LiFiClient();

export default lifiClient;
export { LiFiClient };
