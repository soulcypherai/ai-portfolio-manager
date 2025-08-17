import axios from "axios";
import "dotenv/config";
import { createPublicClient, formatUnits, http, parseUnits } from "viem";
import { arbitrum, avalanche, base, mainnet, optimism } from "viem/chains";

import { logger } from "../lib/cloudwatch-logger.js";

/**
 * Stargate Bridge Service for cross-chain USDC transfers
 * Provides bridging functionality across supported chains using LayerZero/Stargate
 */
class StargateService {
  constructor() {
    this.initialized = false;

    // Stargate API configuration
    this.API_BASE =
      process.env.STARGATE_API_URL || "https://api.stargate.finance";
    this.apiKey = process.env.STARGATE_API_KEY;

    // Chain configurations with Stargate chain IDs and correct contract addresses
    this.chainConfigs = {
      1: {
        name: "Ethereum",
        key: "ethereum",
        stargateChainId: 30101, // Updated endpoint ID
        chain: mainnet,
        usdcAddress: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
        stargateRouter: "0x6d6620eFa72948C5f68A3C8646d58C00d3f4A980", // TokenMessaging contract
        stargatePool: "0xc026395860Db2d07ee33e05fE50ed7bD583189C7", // StargatePoolUSDC
        poolId: 1, // USDC pool ID
        rpcUrl: process.env.ETHEREUM_RPC_URL || "https://eth.llamarpc.com",
      },
      42161: {
        name: "Arbitrum",
        key: "arbitrum",
        stargateChainId: 30110, // Updated endpoint ID
        chain: arbitrum,
        usdcAddress: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
        stargateRouter: "0x19cFCE47eD54a88614648DC3f19A5980097007dD", // TokenMessaging contract
        stargatePool: "0xe8CDF27AcD73a434D661C84887215F7598e7d0d3", // StargatePoolUSDC
        poolId: 1,
        rpcUrl: process.env.ARBITRUM_RPC_URL || "https://arbitrum.llamarpc.com",
      },
      10: {
        name: "Optimism",
        key: "optimism",
        stargateChainId: 30111, // Updated endpoint ID
        chain: optimism,
        usdcAddress: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85",
        stargateRouter: "0xF1fCb4CBd57B67d683972A59B6a7b1e2E8Bf27E6", // TokenMessaging contract
        stargatePool: "0xcE8CcA271Ebc0533920C83d39F417ED6A0abB7D0", // StargatePoolUSDC
        poolId: 1,
        rpcUrl: process.env.OPTIMISM_RPC_URL || "https://optimism.llamarpc.com",
      },
      8453: {
        name: "Base",
        key: "base",
        stargateChainId: 30184, // Updated endpoint ID
        chain: base,
        usdcAddress: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        stargateRouter: "0x5634c4a5FEd09819E3c46D86A965Dd9447d86e47", // TokenMessaging contract
        stargatePool: "0x27a16dc786820B16E5c9028b75B99F6f604b5d26", // StargatePoolUSDC
        poolId: 1,
        rpcUrl: process.env.BASE_RPC_URL || "https://base.llamarpc.com",
      },
      43114: {
        name: "Avalanche",
        key: "avalanche",
        stargateChainId: 30106, // Updated endpoint ID
        chain: avalanche,
        usdcAddress: "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E",
        stargateRouter: "0x17E450Be3Ba9557F2378E20d64AD417E59Ef9A34", // TokenMessaging contract
        stargatePool: "0x5634c4a5FEd09819E3c46D86A965Dd9447d86e47", // StargatePoolUSDC
        poolId: 1,
        rpcUrl:
          process.env.AVALANCHE_RPC_URL || "https://avalanche.llamarpc.com",
      },
    };

    // Create public clients for each chain
    this.publicClients = {};

    // Stargate Router ABI (minimal for fee quotes)
    this.STARGATE_ROUTER_ABI = [
      {
        inputs: [
          { name: "_dstChainId", type: "uint16" },
          { name: "_functionType", type: "uint8" },
          { name: "_toAddress", type: "bytes" },
          { name: "_transferAndCallPayload", type: "bytes" },
        ],
        name: "quoteLayerZeroFee",
        outputs: [
          { name: "", type: "uint256" },
          { name: "", type: "uint256" },
        ],
        stateMutability: "view",
        type: "function",
      },
    ];
  }

  /**
   * Initialize the Stargate service
   */
  async initialize() {
    try {
      if (!this.apiKey) {
        logger.warn(
          "Stargate API key not configured - using public endpoints",
          {
            component: "StargateService",
          },
        );
      }

      // Initialize public clients for all supported chains
      for (const [chainId, config] of Object.entries(this.chainConfigs)) {
        this.publicClients[chainId] = createPublicClient({
          chain: config.chain,
          transport: http(config.rpcUrl),
        });
      }

      this.initialized = true;
      logger.info("Stargate service initialized successfully", {
        component: "StargateService",
        supportedChains: Object.keys(this.chainConfigs).map(Number),
        hasApiKey: !!this.apiKey,
      });
    } catch (error) {
      logger.error("Failed to initialize Stargate service", {
        error: error.message,
        component: "StargateService",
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
   * Get bridge quote for USDC transfer between chains
   */
  async getBridgeQuote(fromChainId, toChainId, amount, userAddress) {
    await this.ensureInitialized();

    try {
      const fromConfig = this.chainConfigs[fromChainId];
      const toConfig = this.chainConfigs[toChainId];

      if (!fromConfig || !toConfig) {
        throw new Error(
          `Unsupported chain - from: ${fromChainId}, to: ${toChainId}`,
        );
      }

      logger.info("Requesting Stargate bridge quote", {
        component: "StargateService",
        fromChain: fromConfig.name,
        toChain: toConfig.name,
        amount,
        userAddress,
      });

      // Convert amount to proper units (USDC has 6 decimals)
      const amountInUnits = parseUnits(amount.toString(), 6);

      // Get LayerZero fee estimate
      const publicClient = this.publicClients[fromChainId];
      const toAddressBytes = `0x${userAddress.slice(2).padStart(64, "0")}`; // Convert address to bytes32

      const [nativeFee, zroFee] = await publicClient.readContract({
        address: fromConfig.stargateRouter,
        abi: this.STARGATE_ROUTER_ABI,
        functionName: "quoteLayerZeroFee",
        args: [
          toConfig.stargateChainId,
          1, // Function type for swap
          toAddressBytes,
          "0x", // Empty payload
        ],
      });

      // Stargate fee is typically 0.06% of amount
      const stargateFeeBps = 6; // 6 basis points = 0.06%
      const stargateFee =
        (amountInUnits * BigInt(stargateFeeBps)) / BigInt(10000);

      // Output amount after Stargate fee
      const outputAmount = amountInUnits - stargateFee;

      // Estimated completion time (Stargate is typically 1-5 minutes)
      const estimatedTime = this.getEstimatedBridgeTime(fromChainId, toChainId);

      const quote = {
        fromChain: fromChainId,
        toChain: toChainId,
        fromAmount: amountInUnits.toString(),
        outputAmount: outputAmount.toString(),
        stargateFee: stargateFee.toString(),
        nativeFee: nativeFee.toString(),
        totalFee: (stargateFee + nativeFee).toString(),
        estimatedTime,
        route: {
          fromConfig,
          toConfig,
          poolId: fromConfig.poolId,
          dstChainId: toConfig.stargateChainId,
        },
      };

      logger.info("Stargate bridge quote generated", {
        component: "StargateService",
        fromChain: fromConfig.name,
        toChain: toConfig.name,
        inputAmount: formatUnits(amountInUnits, 6),
        outputAmount: formatUnits(outputAmount, 6),
        stargateFee: formatUnits(stargateFee, 6),
        nativeFee: formatUnits(nativeFee, 18),
        estimatedTime,
      });

      return {
        success: true,
        quote,
      };
    } catch (error) {
      logger.error("Failed to get Stargate bridge quote", {
        error: error.message,
        component: "StargateService",
        fromChainId,
        toChainId,
        amount,
        userAddress,
      });

      return {
        success: false,
        error: error.message,
        details: error,
      };
    }
  }

  /**
   * Get estimated bridge completion time based on chain pair
   */
  getEstimatedBridgeTime(fromChainId, toChainId) {
    // Base times in seconds
    const baseTimes = {
      1: 300, // Ethereum: 5 minutes (slower due to finality)
      42161: 180, // Arbitrum: 3 minutes
      10: 180, // Optimism: 3 minutes
      8453: 120, // Base: 2 minutes
      43114: 240, // Avalanche: 4 minutes
    };

    const fromTime = baseTimes[fromChainId] || 300;
    const toTime = baseTimes[toChainId] || 300;

    // Return the maximum of the two (bottleneck chain)
    return Math.max(fromTime, toTime);
  }

  /**
   * Check if bridge route is supported
   */
  async isBridgeRouteSupported(fromChainId, toChainId) {
    const fromConfig = this.chainConfigs[fromChainId];
    const toConfig = this.chainConfigs[toChainId];

    return !!(fromConfig && toConfig && fromChainId !== toChainId);
  }

  /**
   * Get all supported bridge routes
   */
  getSupportedRoutes() {
    const chains = Object.keys(this.chainConfigs).map(Number);
    const routes = [];

    for (const fromChain of chains) {
      for (const toChain of chains) {
        if (fromChain !== toChain) {
          routes.push({
            from: fromChain,
            to: toChain,
            fromName: this.chainConfigs[fromChain].name,
            toName: this.chainConfigs[toChain].name,
            estimatedTime: this.getEstimatedBridgeTime(fromChain, toChain),
          });
        }
      }
    }

    return routes;
  }

  /**
   * Get chain configuration
   */
  getChainConfig(chainId) {
    return this.chainConfigs[chainId];
  }

  /**
   * Get all supported chains
   */
  getSupportedChains() {
    return Object.keys(this.chainConfigs).map(Number);
  }

  /**
   * Validate bridge parameters
   */
  validateBridgeParams(fromChainId, toChainId, amount, userAddress) {
    // Check chain support
    if (!this.chainConfigs[fromChainId]) {
      throw new Error(`Unsupported source chain: ${fromChainId}`);
    }

    if (!this.chainConfigs[toChainId]) {
      throw new Error(`Unsupported destination chain: ${toChainId}`);
    }

    // Check same chain
    if (fromChainId === toChainId) {
      throw new Error("Source and destination chains cannot be the same");
    }

    // Check amount
    const minAmount = 1; // $1 minimum
    const maxAmount = 100000; // $100k maximum

    if (amount < minAmount) {
      throw new Error(`Amount too small. Minimum: $${minAmount}`);
    }

    if (amount > maxAmount) {
      throw new Error(`Amount too large. Maximum: $${maxAmount}`);
    }

    // Check address format
    if (!userAddress || !/^0x[a-fA-F0-9]{40}$/.test(userAddress)) {
      throw new Error("Invalid user address format");
    }

    return true;
  }
}

// Export singleton instance
export default new StargateService();
