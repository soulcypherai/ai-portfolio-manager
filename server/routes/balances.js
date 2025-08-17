import express from "express";

import { logger } from "../lib/cloudwatch-logger.js";
import { verifyJWTMiddleware } from "../middleware/auth.js";
import balanceService from "../services/balanceService.js";
import cdpWalletService from "../services/cdpWalletService.js";
import tokenPurchaseService from "../services/tokenPurchaseService.js";

const router = express.Router();

// Apply authentication to all routes
router.use(verifyJWTMiddleware);

/**
 * Helper function to get user's wallet address
 */
async function getUserWalletAddress(userId) {
  try {
    const walletInfo = await cdpWalletService.getWalletForUser(userId);
    if (!walletInfo) {
      throw new Error("CDP wallet not found for user");
    }
    return walletInfo.cdpAddress;
  } catch (error) {
    logger.error("Failed to get user wallet address", {
      error: error.message,
      userId,
      component: "BalanceRoutes",
    });
    throw error;
  }
}

/**
 * GET /api/balances
 * Get USDC balances across all supported chains for authenticated user
 */
router.get("/", async (req, res) => {
  try {
    const userId = req.user?.userId;

    if (!userId) {
      return res.status(401).json({
        success: false,
        error: "User ID not found in authentication",
      });
    }

    logger.info("Getting user balances", {
      component: "BalanceRoutes",
      userId,
      route: "GET /api/balances",
    });

    // Get user's wallet address
    const userAddress = await getUserWalletAddress(userId);
    const totalBalance = await balanceService.getTotalUSDCBalance(userAddress);

    res.json({
      success: true,
      data: {
        userId,
        userAddress,
        balances: totalBalance.balances,
        totalBalance: totalBalance.total, // Use the numeric value instead of formatted string
        totalRaw: totalBalance.total.toString(),
        timestamp: new Date().toISOString(),
      },
    });

    logger.debug("Balances retrieved successfully", {
      component: "BalanceRoutes",
      userId,
      userAddress,
      totalBalance: totalBalance.formatted,
    });
  } catch (error) {
    logger.error("Failed to get user balances", {
      error: error.message,
      component: "BalanceRoutes",
      userId: req.user?.userId,
      route: "GET /api/balances",
    });

    res.status(500).json({
      success: false,
      error: "Failed to retrieve balances",
      message: error.message,
    });
  }
});

/**
 * GET /api/balances/chain/:chainId
 * Get USDC balance for specific chain
 */
router.get("/chain/:chainId", async (req, res) => {
  try {
    const userId = req.user?.userId;
    const chainId = parseInt(req.params.chainId);

    if (!userId) {
      return res.status(401).json({
        success: false,
        error: "User ID not found in authentication",
      });
    }

    if (isNaN(chainId)) {
      return res.status(400).json({
        success: false,
        error: "Invalid chain ID",
      });
    }

    logger.info("Getting chain balance", {
      component: "BalanceRoutes",
      userId,
      chainId,
      route: "GET /api/balances/chain/:chainId",
    });

    // Get user's wallet address
    const userAddress = await getUserWalletAddress(userId);
    const balance = await balanceService.getUSDCBalance(userAddress, chainId);

    res.json({
      success: true,
      data: {
        userId,
        userAddress,
        chainId,
        balance: balance.formatted,
        raw: balance.raw,
        decimals: balance.decimals,
        timestamp: new Date().toISOString(),
      },
    });

    logger.debug("Chain balance retrieved successfully", {
      component: "BalanceRoutes",
      userId,
      userAddress,
      chainId,
      balance: balance.formatted,
    });
  } catch (error) {
    logger.error("Failed to get chain balance", {
      error: error.message,
      component: "BalanceRoutes",
      userId: req.user?.userId,
      chainId: req.params.chainId,
      route: "GET /api/balances/chain/:chainId",
    });

    res.status(500).json({
      success: false,
      error: "Failed to retrieve chain balance",
      message: error.message,
    });
  }
});

/**
 * POST /api/balances/refresh
 * Clear balance cache and get fresh balances
 */
router.post("/refresh", async (req, res) => {
  try {
    const userId = req.user?.userId;

    if (!userId) {
      return res.status(401).json({
        success: false,
        error: "User ID not found in authentication",
      });
    }

    logger.info("Refreshing user balance cache", {
      component: "BalanceRoutes",
      userId,
      route: "POST /api/balances/refresh",
    });

    // Get user's wallet address
    const userAddress = await getUserWalletAddress(userId);
    await balanceService.clearBalanceCache(userAddress);
    const totalBalance = await balanceService.getTotalUSDCBalance(userAddress);

    res.json({
      success: true,
      data: {
        userId,
        userAddress,
        balances: totalBalance.balances,
        totalBalance: totalBalance.formatted,
        totalRaw: totalBalance.total.toString(),
        refreshed: true,
        timestamp: new Date().toISOString(),
      },
    });

    logger.debug("Balance cache refreshed successfully", {
      component: "BalanceRoutes",
      userId,
      userAddress,
      totalBalance: totalBalance.formatted,
    });
  } catch (error) {
    logger.error("Failed to refresh balance cache", {
      error: error.message,
      component: "BalanceRoutes",
      userId: req.user?.userId,
      route: "POST /api/balances/refresh",
    });

    res.status(500).json({
      success: false,
      error: "Failed to refresh balance cache",
      message: error.message,
    });
  }
});

/**
 * POST /api/balances/quote
 * Get purchase quote for token
 */
router.post("/quote", async (req, res) => {
  try {
    const userId = req.user?.userId;
    const { tokenAddress, chainId, usdcAmount } = req.body;

    if (!userId) {
      return res.status(401).json({
        success: false,
        error: "User ID not found in authentication",
      });
    }

    if (!tokenAddress || !chainId || !usdcAmount) {
      return res.status(400).json({
        success: false,
        error: "Missing required fields: tokenAddress, chainId, usdcAmount",
      });
    }

    logger.info("Getting purchase quote", {
      component: "BalanceRoutes",
      userId,
      tokenAddress,
      chainId,
      usdcAmount,
      route: "POST /api/balances/quote",
    });

    // Get user's wallet address
    const userAddress = await getUserWalletAddress(userId);
    const quote = await tokenPurchaseService.getPurchaseQuote(
      tokenAddress,
      chainId,
      usdcAmount,
      userAddress,
    );

    res.json({
      success: true,
      data: {
        userId,
        userAddress,
        tokenAddress,
        chainId,
        usdcAmount,
        quote,
        timestamp: new Date().toISOString(),
      },
    });

    logger.debug("Purchase quote retrieved successfully", {
      component: "BalanceRoutes",
      userId,
      userAddress,
      tokenAddress,
      success: quote.success,
    });
  } catch (error) {
    logger.error("Failed to get purchase quote", {
      error: error.message,
      component: "BalanceRoutes",
      userId: req.user?.userId,
      body: req.body,
      route: "POST /api/balances/quote",
    });

    res.status(500).json({
      success: false,
      error: "Failed to get purchase quote",
      message: error.message,
    });
  }
});

/**
 * POST /api/balances/execute-purchase
 * Execute token purchase (Phase 4A - same chain only)
 */
router.post("/execute-purchase", async (req, res) => {
  try {
    const userId = req.user?.userId;
    const { tokenAddress, chainId, usdcAmount } = req.body;

    if (!userId) {
      return res.status(401).json({
        success: false,
        error: "User ID not found in authentication",
      });
    }

    if (!tokenAddress || !chainId || !usdcAmount) {
      return res.status(400).json({
        success: false,
        error: "Missing required fields: tokenAddress, chainId, usdcAmount",
      });
    }

    logger.info("Executing token purchase", {
      component: "BalanceRoutes",
      userId,
      tokenAddress,
      chainId,
      usdcAmount,
      route: "POST /api/balances/execute-purchase",
    });

    // Get user's wallet address
    const userAddress = await getUserWalletAddress(userId);

    const result = await tokenPurchaseService.executeTokenPurchase(
      tokenAddress,
      chainId,
      usdcAmount,
      userAddress,
    );

    if (result.success) {
      res.json({
        success: true,
        data: {
          userId,
          userAddress,
          tokenAddress,
          chainId,
          usdcAmount,
          transactionId: result.transactionId,
          txHash: result.txHash,
          inputAmount: result.inputAmount,
          outputAmount: result.outputAmount,
          gasEstimate: result.gasEstimate,
          executionTime: result.executionTime,
          timestamp: new Date().toISOString(),
        },
      });

      logger.info("Token purchase executed successfully", {
        component: "BalanceRoutes",
        userId,
        userAddress,
        tokenAddress,
        transactionId: result.transactionId,
        txHash: result.txHash,
      });
    } else {
      res.status(400).json({
        success: false,
        error: result.error,
        transactionId: result.transactionId,
        data: {
          userId,
          userAddress,
          tokenAddress,
          chainId,
          usdcAmount,
          timestamp: new Date().toISOString(),
        },
      });
    }
  } catch (error) {
    logger.error("Failed to execute token purchase", {
      error: error.message,
      component: "BalanceRoutes",
      userId: req.user?.userId,
      body: req.body,
      route: "POST /api/balances/execute-purchase",
    });

    res.status(500).json({
      success: false,
      error: "Failed to execute token purchase",
      message: error.message,
    });
  }
});

/**
 * GET /api/balances/chains
 * Get supported chains information
 */
router.get("/chains", async (req, res) => {
  try {
    logger.info("Getting supported chains", {
      component: "BalanceRoutes",
      route: "GET /api/balances/chains",
    });

    const supportedChains = balanceService.getSupportedChains();

    res.json({
      success: true,
      data: {
        chains: supportedChains,
        totalChains: supportedChains.length,
        timestamp: new Date().toISOString(),
      },
    });

    logger.debug("Supported chains retrieved successfully", {
      component: "BalanceRoutes",
      chainCount: supportedChains.length,
    });
  } catch (error) {
    logger.error("Failed to get supported chains", {
      error: error.message,
      component: "BalanceRoutes",
      route: "GET /api/balances/chains",
    });

    res.status(500).json({
      success: false,
      error: "Failed to get supported chains",
      message: error.message,
    });
  }
});

/**
 * GET /api/balances/transactions
 * Get transaction history for user
 */
router.get("/transactions", async (req, res) => {
  try {
    const userId = req.user?.userId;
    const { limit = 50, offset = 0, status, chainId } = req.query;

    if (!userId) {
      return res.status(401).json({
        success: false,
        error: "User ID not found in authentication",
      });
    }

    logger.info("Getting user transaction history", {
      component: "BalanceRoutes",
      userId,
      limit,
      offset,
      status,
      chainId,
      route: "GET /api/balances/transactions",
    });

    // Get user's wallet address
    const userAddress = await getUserWalletAddress(userId);

    const transactions = await tokenPurchaseService.getUserTransactionHistory(
      userAddress,
      {
        limit: parseInt(limit),
        offset: parseInt(offset),
        status,
        chainId: chainId ? parseInt(chainId) : undefined,
      },
    );

    res.json({
      success: true,
      data: {
        userId,
        userAddress,
        transactions,
        pagination: {
          limit: parseInt(limit),
          offset: parseInt(offset),
          total: transactions.length,
        },
        filters: { status, chainId },
        timestamp: new Date().toISOString(),
      },
    });

    logger.debug("Transaction history retrieved successfully", {
      component: "BalanceRoutes",
      userId,
      userAddress,
      transactionCount: transactions.length,
    });
  } catch (error) {
    logger.error("Failed to get transaction history", {
      error: error.message,
      component: "BalanceRoutes",
      userId: req.user?.userId,
      query: req.query,
      route: "GET /api/balances/transactions",
    });

    res.status(500).json({
      success: false,
      error: "Failed to retrieve transaction history",
      message: error.message,
    });
  }
});

export default router;
