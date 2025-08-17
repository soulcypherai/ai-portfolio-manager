import { Router } from "express";

import { logger } from "../lib/cloudwatch-logger.js";
import { verifyJWTMiddleware } from "../middleware/auth.js";
import trendingTokensService from "../services/trendingTokensService.js";

const router = Router();

/**
 * @route GET /api/trending-tokens
 * @desc Get trending tokens data
 * @access Private
 */
router.get("/", verifyJWTMiddleware, async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 10;
    const tokens = await trendingTokensService.getTrendingTokensForAI(limit);

    res.json({
      success: true,
      data: tokens,
      count: tokens.length,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    logger.error("Error fetching trending tokens", {
      error: error.message,
      userId: req.user?.userId,
      component: "trendingTokensRoute",
    });

    res.status(500).json({
      success: false,
      error: "Failed to fetch trending tokens data",
      message: error.message,
    });
  }
});

/**
 * @route GET /api/trending-tokens/status
 * @desc Get cache status information
 * @access Private
 */
router.get("/status", verifyJWTMiddleware, async (req, res) => {
  try {
    const status = await trendingTokensService.getCacheStatus();

    res.json({
      success: true,
      cache: status,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    logger.error("Error fetching cache status", {
      error: error.message,
      userId: req.user?.userId,
      component: "trendingTokensRoute",
    });

    res.status(500).json({
      success: false,
      error: "Failed to fetch cache status",
    });
  }
});

/**
 * @route POST /api/trending-tokens/refresh
 * @desc Force refresh trending tokens data
 * @access Private
 */
router.post("/refresh", verifyJWTMiddleware, async (req, res) => {
  try {
    logger.info("Manual refresh of trending tokens requested", {
      userId: req.user?.userId,
      component: "trendingTokensRoute",
    });

    const tokens = await trendingTokensService.refreshTrendingTokensData();

    res.json({
      success: true,
      message: "Trending tokens data refreshed successfully",
      tokenCount: tokens.length,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    logger.error("Error refreshing trending tokens", {
      error: error.message,
      userId: req.user?.userId,
      component: "trendingTokensRoute",
    });

    res.status(500).json({
      success: false,
      error: "Failed to refresh trending tokens data",
      message: error.message,
    });
  }
});

/**
 * @route GET /api/trending-tokens/raw
 * @desc Get raw trending tokens data from database
 * @access Private
 */
router.get("/raw", verifyJWTMiddleware, async (req, res) => {
  try {
    const tokens = await trendingTokensService.getCachedTrendingTokens();

    res.json({
      success: true,
      data: tokens,
      count: tokens.length,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    logger.error("Error fetching raw trending tokens", {
      error: error.message,
      userId: req.user?.userId,
      component: "trendingTokensRoute",
    });

    res.status(500).json({
      success: false,
      error: "Failed to fetch raw trending tokens data",
    });
  }
});

export default router;
