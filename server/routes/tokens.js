import { Router } from "express";
import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";

const router = Router();
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * @route GET /api/tokens/addresses
 * @desc Get token contract addresses for all supported chains
 */
router.get("/addresses", async (req, res) => {
  try {
    // Read token addresses from the supporting docs
    const tokenAddressesPath = path.join(
      __dirname,
      "../../supporting-docs/token-addresses.json",
    );
    const tokenAddressesData = await fs.readFile(tokenAddressesPath, "utf-8");
    const tokenAddresses = JSON.parse(tokenAddressesData);

    // Add chain metadata for frontend
    const chainsMetadata = {
      ethereum: {
        chainId: 1,
        name: "Ethereum",
        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
        rpcUrls: ["https://mainnet.infura.io/v3/"],
        blockExplorerUrls: ["https://etherscan.io"],
      },
      avalanche: {
        chainId: 43114,
        name: "Avalanche",
        nativeCurrency: { name: "Avalanche", symbol: "AVAX", decimals: 18 },
        rpcUrls: ["https://api.avax.network/ext/bc/C/rpc"],
        blockExplorerUrls: ["https://snowtrace.io"],
      },
      arbitrum: {
        chainId: 42161,
        name: "Arbitrum One",
        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
        rpcUrls: ["https://arb1.arbitrum.io/rpc"],
        blockExplorerUrls: ["https://arbiscan.io"],
      },
      optimism: {
        chainId: 10,
        name: "Optimism",
        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
        rpcUrls: ["https://mainnet.optimism.io"],
        blockExplorerUrls: ["https://optimistic.etherscan.io"],
      },
      base: {
        chainId: 8453,
        name: "Base",
        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
        rpcUrls: ["https://mainnet.base.org"],
        blockExplorerUrls: ["https://basescan.org"],
      },
    };

    // Enhance token data with chain metadata
    const enhancedTokens = {};

    for (const [tokenSymbol, tokenNetworks] of Object.entries(tokenAddresses)) {
      enhancedTokens[tokenSymbol] = tokenNetworks.map((token) => ({
        ...token,
        chainMetadata: chainsMetadata[token.network],
        decimals: 6, // USDC has 6 decimals on all chains
      }));
    }

    res.json({
      success: true,
      tokens: enhancedTokens,
      supportedChains: Object.keys(chainsMetadata),
    });
  } catch (error) {
    console.error("Error fetching token addresses:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch token addresses",
      error: error.message,
    });
  }
});

/**
 * @route GET /api/tokens/usdc/:network
 * @desc Get USDC address for a specific network
 */
router.get("/usdc/:network", async (req, res) => {
  try {
    const { network } = req.params;

    const tokenAddressesPath = path.join(
      __dirname,
      "../../supporting-docs/token-addresses.json",
    );
    const tokenAddressesData = await fs.readFile(tokenAddressesPath, "utf-8");
    const tokenAddresses = JSON.parse(tokenAddressesData);

    const usdcTokens = tokenAddresses.usdc;
    const networkToken = usdcTokens.find(
      (token) => token.network === network.toLowerCase(),
    );

    if (!networkToken) {
      return res.status(404).json({
        success: false,
        message: `USDC not supported on network: ${network}`,
      });
    }

    res.json({
      success: true,
      token: {
        ...networkToken,
        decimals: 6,
      },
    });
  } catch (error) {
    console.error("Error fetching USDC address:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch USDC address",
      error: error.message,
    });
  }
});

export default router;
