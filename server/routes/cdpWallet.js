import { Router } from "express";

import pool from "../db/index.js";
import { verifyJWTMiddleware } from "../middleware/auth.js";
import cdpWalletService from "../services/cdpWalletService.js";

const router = Router();

/**
 * @route GET /api/cdp-wallet
 * @desc Get CDP wallet info for authenticated user
 */
router.get("/", verifyJWTMiddleware, async (req, res) => {
  try {
    const { userId } = req.user;

    // Get user's CDP wallet info
    const walletInfo = await cdpWalletService.getWalletForUser(userId);

    if (!walletInfo) {
      return res.status(404).json({
        success: false,
        message: "CDP wallet not found for user",
      });
    }

    res.json({
      success: true,
      wallet: {
        address: walletInfo.cdpAddress,
        chain: walletInfo.chain,
        isTestnet: walletInfo.isTestnet,
        accountName: walletInfo.accountName,
      },
    });
  } catch (error) {
    console.error("Error getting CDP wallet:", error);
    res.status(500).json({
      success: false,
      message: "Failed to get CDP wallet info",
      error: error.message,
    });
  }
});

/**
 * @route POST /api/cdp-wallet/create
 * @desc Create CDP wallet for authenticated user
 */
router.post("/create", verifyJWTMiddleware, async (req, res) => {
  try {
    const { userId } = req.user;

    // Check if user already has a CDP wallet
    const existingWallet = await cdpWalletService.getWalletForUser(userId);
    if (existingWallet) {
      return res.json({
        success: true,
        message: "CDP wallet already exists",
        wallet: {
          address: existingWallet.cdpAddress,
          chain: existingWallet.chain,
          isTestnet: existingWallet.isTestnet,
          accountName: existingWallet.accountName,
        },
      });
    }

    // Create new CDP wallet
    const walletResult = await cdpWalletService.createWalletForUser(userId);

    // Update user record
    await cdpWalletService.updateUserWithCdpWallet(
      userId,
      walletResult.cdpAddress,
    );

    res.json({
      success: true,
      message: "CDP wallet created successfully",
      wallet: {
        address: walletResult.cdpAddress,
        chain: walletResult.chain,
        isTestnet: walletResult.isTestnet,
        accountName: walletResult.accountName,
      },
    });
  } catch (error) {
    console.error("Error creating CDP wallet:", error);
    res.status(500).json({
      success: false,
      message: "Failed to create CDP wallet",
      error: error.message,
    });
  }
});

/**
 * @route GET /api/cdp-wallet/balance
 * @desc Get CDP wallet balance for authenticated user
 */
router.get("/balance", verifyJWTMiddleware, async (req, res) => {
  try {
    const { userId } = req.user;

    const balanceInfo = await cdpWalletService.getWalletBalance(userId);

    res.json({
      success: true,
      balance: balanceInfo,
    });
  } catch (error) {
    console.error("Error getting CDP wallet balance:", error);
    res.status(500).json({
      success: false,
      message: "Failed to get wallet balance",
      error: error.message,
    });
  }
});

/**
 * @route POST /api/cdp-wallet/request-testnet-funds
 * @desc Request testnet funds for user's CDP wallet (testnet only)
 */
router.post("/request-testnet-funds", verifyJWTMiddleware, async (req, res) => {
  try {
    const { userId } = req.user;

    // Only allow on testnet
    const isTestnet = process.env.CDP_WALLET_NETWORK === "base-sepolia";
    if (!isTestnet) {
      return res.status(400).json({
        success: false,
        message: "Testnet funds only available on testnet",
      });
    }

    const walletInfo = await cdpWalletService.getWalletForUser(userId);
    if (!walletInfo) {
      return res.status(404).json({
        success: false,
        message: "CDP wallet not found",
      });
    }

    // Request faucet funds
    const { transactionHash } = await cdpWalletService.cdp.evm.requestFaucet({
      address: walletInfo.cdpAddress,
      network: "base-sepolia",
      token: "eth",
    });

    res.json({
      success: true,
      message: "Testnet funds requested successfully",
      transactionHash,
    });
  } catch (error) {
    console.error("Error requesting testnet funds:", error);
    res.status(500).json({
      success: false,
      message: "Failed to request testnet funds",
      error: error.message,
    });
  }
});

export default router;
