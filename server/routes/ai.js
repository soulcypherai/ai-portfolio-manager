/**
 * AI Token Purchase Routes
 * Provides specialized endpoints for AI-initiated token purchases
 */

import express from "express";
import { verifyJWTMiddleware } from "../middleware/auth.js";
import tokenPurchaseService from "../services/tokenPurchaseService.js";
import balanceService from "../services/balanceService.js";
import cdpWalletService from "../services/cdpWalletService.js";
import { logger } from "../lib/cloudwatch-logger.js";

const router = express.Router();

// Store socket.io instance for WebSocket events
let io = null;

/**
 * Initialize AI routes with socket.io instance
 */
export function initializeAIRoutes(socketIO) {
  io = socketIO;
  logger.info("AI routes initialized with WebSocket support", {
    component: "AIRoutes"
  });
}

/**
 * Emit AI purchase progress via WebSocket
 */
function emitAIPurchaseProgress(userAddress, eventType, data) {
  if (!io) return;
  
  try {
    const balanceNamespace = io.of("/balance");
    balanceNamespace.to(`user-transactions-${userAddress}`).emit(eventType, {
      type: eventType,
      data: {
        ...data,
        timestamp: new Date().toISOString()
      }
    });
    
    logger.debug("AI purchase WebSocket event emitted", {
      component: "AIRoutes",
      userAddress,
      eventType,
    });
  } catch (error) {
    logger.error("Failed to emit AI purchase WebSocket event", {
      error: error.message,
      component: "AIRoutes",
      userAddress,
      eventType,
    });
  }
}

/**
 * Helper function to get user's wallet address
 */
async function getUserWalletAddress(userId) {
  try {
    const walletInfo = await cdpWalletService.getWalletForUser(userId);
    if (!walletInfo) {
      throw new Error("CDP wallet not found for user");
    }
    return walletInfo.viemAddress;
  } catch (error) {
    logger.error("Failed to get user wallet address", {
      error: error.message,
      userId,
      component: "AIRoutes",
    });
    throw error;
  }
}

/**
 * GET /api/ai/trending-tokens
 * Get trending tokens formatted for AI consumption
 */
router.get("/trending-tokens", verifyJWTMiddleware, async (req, res) => {
  try {
    const userId = req.user?.userId;

    if (!userId) {
      return res.status(401).json({
        success: false,
        error: "User ID not found in authentication",
      });
    }

    logger.info("Getting trending tokens for AI", {
      component: "AIRoutes",
      userId,
      route: "GET /api/ai/trending-tokens",
    });

    // Get trending tokens from the existing service
    try {
      const trendingResponse = await fetch(`http://localhost:${process.env.PORT || 3001}/api/trending-tokens`);
      
      if (!trendingResponse.ok) {
        throw new Error(`Trending tokens service error: ${trendingResponse.statusText}`);
      }

      const trendingData = await trendingResponse.json();
      
      // Format for AI consumption
      const formattedTokens = (trendingData.tokens || []).slice(0, 10).map(token => ({
        symbol: token.symbol,
        name: token.name,
        price: parseFloat(token.current_price || token.price || 0),
        change24h: parseFloat(token.price_change_percentage_24h || token.change24h || 0),
        marketCap: token.market_cap,
        description: token.description || `${token.name} is a cryptocurrency token.`
      }));

      const response = {
        success: true,
        data: {
          tokens: formattedTokens,
          timestamp: new Date().toISOString(),
          count: formattedTokens.length
        }
      };

      res.json(response);

      logger.debug("Trending tokens retrieved for AI", {
        component: "AIRoutes",
        userId,
        tokenCount: formattedTokens.length,
      });

    } catch (fetchError) {
      logger.warn("Failed to fetch from trending tokens service, using fallback", {
        error: fetchError.message,
        component: "AIRoutes",
        userId,
      });

      // Fallback with mock data if service is unavailable
      const fallbackTokens = [
        {
          symbol: "BTC",
          name: "Bitcoin",
          price: 67500.00,
          change24h: 2.5,
          marketCap: 1330000000000,
          description: "Bitcoin is the world's first cryptocurrency and digital payment system."
        },
        {
          symbol: "ETH", 
          name: "Ethereum",
          price: 3800.00,
          change24h: 1.8,
          marketCap: 456000000000,
          description: "Ethereum is a decentralized platform for smart contracts."
        },
        {
          symbol: "DOGE",
          name: "Dogecoin", 
          price: 0.15,
          change24h: 5.2,
          marketCap: 22000000000,
          description: "Dogecoin is a fun, new and rapidly growing form of digital currency."
        }
      ];

      res.json({
        success: true,
        data: {
          tokens: fallbackTokens,
          timestamp: new Date().toISOString(),
          count: fallbackTokens.length,
          fallback: true
        }
      });
    }

  } catch (error) {
    logger.error("Failed to get trending tokens for AI", {
      error: error.message,
      component: "AIRoutes",
      userId: req.user?.userId,
      route: "GET /api/ai/trending-tokens",
    });

    res.status(500).json({
      success: false,
      error: "Failed to retrieve trending tokens",
      message: error.message,
    });
  }
});

/**
 * GET /api/ai/max-buy-amount
 * Calculate maximum purchasable amount for a specific token with cross-chain strategy
 */
router.get("/max-buy-amount", verifyJWTMiddleware, async (req, res) => {
  try {
    const userId = req.user?.userId;
    const { tokenAddress, chainId } = req.query;

    if (!userId) {
      return res.status(401).json({
        success: false,
        error: "User ID not found in authentication",
      });
    }

    if (!tokenAddress || !chainId) {
      return res.status(400).json({
        success: false,
        error: "tokenAddress and chainId are required",
      });
    }

    logger.info("Calculating max buy amount for AI purchase", {
      component: "AIRoutes",
      userId,
      tokenAddress,
      chainId: parseInt(chainId),
      route: "GET /api/ai/max-buy-amount",
    });

    // Get user's wallet address
    const userAddress = await getUserWalletAddress(userId);

    // Get all chain balances
    const allBalances = await balanceService.getAllChainBalances(userAddress);
    
    // Calculate total available USDC across all chains
    let totalAvailable = 0;
    let balanceBreakdown = {};
    
    for (const chainBalance of allBalances) {
      const balance = parseFloat(chainBalance.balance || "0");
      totalAvailable += balance;
      balanceBreakdown[chainBalance.chainName] = {
        chainId: chainBalance.chainId,
        balance: balance,
        formatted: `$${balance.toFixed(2)}`
      };
    }

    // Create a mock token object for strategy determination
    const token = {
      address: tokenAddress,
      chain_id: parseInt(chainId)
    };

    // Determine purchase strategy for the maximum available amount
    const strategy = await tokenPurchaseService.determinePurchaseStrategy(
      token,
      totalAvailable.toString(),
      userAddress
    );

    // Prepare response
    const response = {
      success: true,
      data: {
        maxBuyAmount: totalAvailable,
        totalAvailable: totalAvailable,
        strategy: strategy.strategy,
        breakdown: balanceBreakdown,
        executionPlan: {
          viable: strategy.strategy !== "INSUFFICIENT_BALANCE",
          bridgeRequired: strategy.strategy === "CROSS_CHAIN_PURCHASE",
          sourceChain: strategy.sourceChain || null,
          targetChain: strategy.targetChain || null,
          estimatedDuration: strategy.strategy === "CROSS_CHAIN_PURCHASE" ? "2-3 minutes" : "30-60 seconds"
        }
      }
    };

    res.json(response);

    logger.debug("Max buy amount calculated successfully", {
      component: "AIRoutes",
      userId,
      userAddress,
      totalAvailable,
      strategy: strategy.strategy,
    });

  } catch (error) {
    logger.error("Failed to calculate max buy amount", {
      error: error.message,
      component: "AIRoutes",
      userId: req.user?.userId,
      query: req.query,
      route: "GET /api/ai/max-buy-amount",
    });

    res.status(500).json({
      success: false,
      error: "Failed to calculate maximum buy amount",
      message: error.message,
    });
  }
});

/**
 * POST /api/ai/execute-purchase
 * Execute AI-initiated token purchase with cross-chain strategy
 */
router.post("/execute-purchase", verifyJWTMiddleware, async (req, res) => {
  try {
    const userId = req.user?.userId;
    const { tokenAddress, chainId, amountUSD, userConfirmation = true } = req.body;

    if (!userId) {
      return res.status(401).json({
        success: false,
        error: "User ID not found in authentication",
      });
    }

    if (!tokenAddress || !chainId || !amountUSD) {
      return res.status(400).json({
        success: false,
        error: "tokenAddress, chainId, and amountUSD are required",
      });
    }

    if (!userConfirmation) {
      return res.status(400).json({
        success: false,
        error: "User confirmation is required for AI purchases",
      });
    }

    logger.info("Starting AI-initiated token purchase", {
      component: "AIRoutes",
      userId,
      tokenAddress,
      chainId: parseInt(chainId),
      amountUSD,
      route: "POST /api/ai/execute-purchase",
    });

    // Get user's wallet address
    const userAddress = await getUserWalletAddress(userId);

    // Create token object for purchase
    const token = {
      address: tokenAddress,
      chain_id: parseInt(chainId)
    };

    // Determine optimal purchase strategy
    const strategy = await tokenPurchaseService.determinePurchaseStrategy(
      token,
      amountUSD.toString(),
      userAddress
    );

    if (strategy.strategy === "INSUFFICIENT_BALANCE") {
      return res.status(400).json({
        success: false,
        error: "Insufficient balance for purchase",
        data: {
          required: parseFloat(amountUSD),
          available: strategy.totalAvailable || 0,
          shortage: parseFloat(amountUSD) - (strategy.totalAvailable || 0)
        }
      });
    }

    // Emit AI purchase started event
    emitAIPurchaseProgress(userAddress, "ai-token-purchase-started", {
      tokenSymbol: "Token", // We'll get this from the token service later
      amountUSD: parseFloat(amountUSD),
      strategy: strategy.strategy,
      estimatedDuration: strategy.strategy === "CROSS_CHAIN_PURCHASE" ? "2-3 minutes" : "30-60 seconds"
    });

    // Execute purchase with predetermined strategy
    const purchaseResult = await tokenPurchaseService.executeWithPredeterminedStrategy(
      tokenAddress,
      parseInt(chainId),
      amountUSD.toString(),
      userId,
      strategy,
      (update) => {
        // Emit real-time progress updates via WebSocket
        emitAIPurchaseProgress(userAddress, "ai-purchase-progress", {
          step: update.step,
          message: update.message,
          progress: update.progress,
          txHash: update.txHash,
          blockExplorer: update.blockExplorer
        });
        
        logger.debug("AI Purchase progress update", {
          component: "AIRoutes",
          userId,
          update,
        });
      }
    );

    // Emit completion event
    if (purchaseResult.success) {
      emitAIPurchaseProgress(userAddress, "ai-purchase-completed", {
        success: true,
        tokenSymbol: "Token", // We'll get this from the result later
        amountReceived: purchaseResult.outputAmount,
        amountPaid: purchaseResult.inputAmount,
        txHash: purchaseResult.txHash,
        transactionId: purchaseResult.transactionId,
        executionTime: purchaseResult.executionTime
      });

      res.json({
        success: true,
        data: {
          transactionId: purchaseResult.transactionId,
          txHash: purchaseResult.txHash,
          outputAmount: purchaseResult.outputAmount,
          inputAmount: purchaseResult.inputAmount,
          strategy: strategy.strategy,
          executionTime: purchaseResult.executionTime,
          gasEstimate: purchaseResult.gasEstimate
        }
      });
    } else {
      emitAIPurchaseProgress(userAddress, "ai-purchase-failed", {
        error: purchaseResult.error,
        step: "execution",
        retryable: false
      });

      res.status(500).json({
        success: false,
        error: "Purchase execution failed",
        message: purchaseResult.error,
        strategy: strategy.strategy
      });
    }

    logger.info("AI purchase execution completed", {
      component: "AIRoutes",
      userId,
      userAddress,
      success: purchaseResult.success,
      transactionId: purchaseResult.transactionId,
    });

  } catch (error) {
    logger.error("Failed to execute AI purchase", {
      error: error.message,
      component: "AIRoutes",
      userId: req.user?.userId,
      body: req.body,
      route: "POST /api/ai/execute-purchase",
    });

    res.status(500).json({
      success: false,
      error: "Failed to execute token purchase",
      message: error.message,
    });
  }
});

/**
 * GET /api/ai/balances
 * Get formatted USDC balances across all chains for AI display
 */
router.get("/balances", verifyJWTMiddleware, async (req, res) => {
  try {
    const userId = req.user?.userId;

    if (!userId) {
      return res.status(401).json({
        success: false,
        error: "User ID not found in authentication",
      });
    }

    logger.info("Getting formatted balances for AI", {
      component: "AIRoutes",
      userId,
      route: "GET /api/ai/balances",
    });

    // Get user's wallet address
    const userAddress = await getUserWalletAddress(userId);

    // Get all chain balances
    const allBalances = await balanceService.getAllChainBalances(userAddress);
    
    // Format for AI consumption
    let totalBalance = 0;
    const formattedBalances = [];
    
    for (const chainBalance of allBalances) {
      const balance = parseFloat(chainBalance.balance || "0");
      totalBalance += balance;
      
      formattedBalances.push({
        chainId: chainBalance.chainId,
        chainName: chainBalance.chainName,
        balance: balance,
        formatted: `$${balance.toFixed(2)}`
      });
    }

    // Sort by balance descending
    formattedBalances.sort((a, b) => b.balance - a.balance);

    const response = {
      success: true,
      data: {
        userAddress,
        totalBalance: totalBalance,
        totalFormatted: `$${totalBalance.toFixed(2)}`,
        balances: formattedBalances,
        timestamp: new Date().toISOString()
      }
    };

    res.json(response);

    logger.debug("Formatted balances retrieved successfully", {
      component: "AIRoutes",
      userId,
      userAddress,
      totalBalance,
      chainCount: formattedBalances.length,
    });

  } catch (error) {
    logger.error("Failed to get formatted balances", {
      error: error.message,
      component: "AIRoutes",
      userId: req.user?.userId,
      route: "GET /api/ai/balances",
    });

    res.status(500).json({
      success: false,
      error: "Failed to retrieve balances",
      message: error.message,
    });
  }
});

/**
 * GET /api/ai/purchase-strategy
 * Get detailed purchase strategy for a specific token and amount
 */
router.get("/purchase-strategy", verifyJWTMiddleware, async (req, res) => {
  try {
    const userId = req.user?.userId;
    const { tokenAddress, chainId, amountUSD } = req.query;

    if (!userId) {
      return res.status(401).json({
        success: false,
        error: "User ID not found in authentication",
      });
    }

    if (!tokenAddress || !chainId || !amountUSD) {
      return res.status(400).json({
        success: false,
        error: "tokenAddress, chainId, and amountUSD are required",
      });
    }

    logger.info("Getting purchase strategy for AI", {
      component: "AIRoutes",
      userId,
      tokenAddress,
      chainId: parseInt(chainId),
      amountUSD,
      route: "GET /api/ai/purchase-strategy",
    });

    // Get user's wallet address
    const userAddress = await getUserWalletAddress(userId);

    // Create token object
    const token = {
      address: tokenAddress,
      chain_id: parseInt(chainId)
    };

    // Get detailed strategy
    const strategy = await tokenPurchaseService.determinePurchaseStrategy(
      token,
      amountUSD,
      userAddress
    );

    // Get all balances for context
    const allBalances = await balanceService.getAllChainBalances(userAddress);
    let totalAvailable = 0;
    const balanceBreakdown = {};
    
    for (const chainBalance of allBalances) {
      const balance = parseFloat(chainBalance.balance || "0");
      totalAvailable += balance;
      balanceBreakdown[chainBalance.chainName] = {
        chainId: chainBalance.chainId,
        balance: balance,
        formatted: `$${balance.toFixed(2)}`
      };
    }

    const response = {
      success: true,
      data: {
        strategy: strategy.strategy,
        viable: strategy.strategy !== "INSUFFICIENT_BALANCE",
        totalAvailable,
        amountRequested: parseFloat(amountUSD),
        balanceBreakdown,
        executionPlan: {
          bridgeRequired: strategy.strategy === "CROSS_CHAIN_PURCHASE",
          sourceChain: strategy.sourceChain,
          targetChain: strategy.targetChain,
          bridgeAmount: strategy.bridgeAmount || 0,
          estimatedDuration: strategy.strategy === "CROSS_CHAIN_PURCHASE" ? "2-3 minutes" : "30-60 seconds"
        },
        strategyDetails: strategy
      }
    };

    res.json(response);

    logger.debug("Purchase strategy retrieved successfully", {
      component: "AIRoutes",
      userId,
      userAddress,
      strategy: strategy.strategy,
      viable: strategy.strategy !== "INSUFFICIENT_BALANCE",
    });

  } catch (error) {
    logger.error("Failed to get purchase strategy", {
      error: error.message,
      component: "AIRoutes",
      userId: req.user?.userId,
      query: req.query,
      route: "GET /api/ai/purchase-strategy",
    });

    res.status(500).json({
      success: false,
      error: "Failed to get purchase strategy",
      message: error.message,
    });
  }
});

export default router;
