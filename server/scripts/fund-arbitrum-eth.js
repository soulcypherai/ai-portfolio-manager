#!/usr/bin/env node
/**
 * Fund Arbitrum wallet with ETH by swapping USDC to ETH on Arbitrum
 * This will give us enough ETH for gas fees on Arbitrum
 */

import "dotenv/config";
import { parseUnits } from "viem";

// Import services  
import LiFiService from "../services/lifiService.js";
import balanceService from "../services/balanceService.js";
import cdpWalletService from "../services/cdpWalletService.js";
import transactionHistoryService from "../services/transactionHistoryService.js";

// Configuration
const CONFIG = {
  userId: "6207b2ee-4ae0-4321-8b8a-bbf8c7d9a3bc",
  chainId: 42161, // Arbitrum
  chainName: "Arbitrum",
  fromToken: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", // USDC on Arbitrum
  toToken: "0x0000000000000000000000000000000000000000", // ETH
  fromSymbol: "USDC",
  toSymbol: "ETH",
  swapAmount: "0.5", // 0.5 USDC → ETH for gas fees
  swapAmountWei: parseUnits("0.5", 6), // 0.5 USDC with 6 decimals
};

async function fundArbitrumETH() {
  let transactionId = null;

  try {
    console.log("💰 Funding Arbitrum wallet with ETH for gas fees...");
    console.log("===================================================");
    console.log(`Swapping: ${CONFIG.swapAmount} USDC → ETH on ${CONFIG.chainName}`);
    console.log("");

    // Step 1: Initialize services
    console.log("🚀 Initializing services...");
    await cdpWalletService.initialize();
    await balanceService.initialize();
    console.log("✅ Services initialized");

    // Step 2: Get CDP wallet
    console.log("\\n🔐 Getting CDP wallet...");
    const wallet = await cdpWalletService.getWalletForUser(CONFIG.userId);
    if (!wallet) {
      throw new Error("Failed to get CDP wallet");
    }
    const userAddress = wallet.viemAddress || wallet.cdpAddress;
    console.log(`✅ Wallet: ${userAddress}`);

    // Step 3: Check USDC balance
    console.log("\\n💰 Checking USDC balance...");
    const usdcBalance = await balanceService.getUSDCBalance(userAddress, CONFIG.chainId);
    const balance = parseFloat(usdcBalance.balance);
    const required = parseFloat(CONFIG.swapAmount);
    
    console.log(`Current USDC balance: ${balance}`);
    console.log(`Required for swap: ${required}`);
    
    if (balance < required) {
      console.log(`❌ Insufficient USDC balance: ${balance} < ${required}`);
      return;
    }

    // Step 4: Get LiFi quote
    console.log("\\n📋 Getting LiFi swap quote...");
    const lifiService = new LiFiService();
    await lifiService.initialize();
    
    const quote = await lifiService.getQuote({
      fromChain: CONFIG.chainId,
      toChain: CONFIG.chainId, 
      fromToken: CONFIG.fromToken,
      toToken: CONFIG.toToken,
      fromAmount: CONFIG.swapAmountWei.toString(),
      fromAddress: userAddress,
      slippage: 0.03, // 3% slippage
    });

    if (!quote?.estimate) {
      throw new Error("Failed to get valid quote from LiFi");
    }

    const estimatedETH = parseFloat(quote.estimate.toAmountMin) / 1e18;
    console.log(`✅ Quote received: ${CONFIG.swapAmount} USDC → ${estimatedETH.toFixed(6)} ETH`);

    // Step 5: Create transaction record
    transactionId = await transactionHistoryService.createTransaction({
      userId: CONFIG.userId,
      userAddress: userAddress,
      transactionType: 'swap',
      tokenAddress: CONFIG.toToken,
      tokenSymbol: CONFIG.toSymbol,
      tokenName: 'Ethereum',
      tokenChainId: CONFIG.chainId,
      inputAmount: CONFIG.swapAmount,
      sourceChainId: CONFIG.chainId,
      destinationChainId: CONFIG.chainId,
      quoteData: {
        fromToken: CONFIG.fromToken,
        fromSymbol: CONFIG.fromSymbol,
        toToken: CONFIG.toToken,
        toSymbol: CONFIG.toSymbol,
        fromAmount: quote.estimate.fromAmount,
        toAmount: quote.estimate.toAmount,
        tool: quote.toolDetails?.name || 'LiFi',
        quoteId: quote.id,
      }
    });

    console.log(`📊 Transaction record created: ${transactionId}`);

    // Step 6: Execute swap
    console.log("\\n🔄 Executing swap...");
    const result = await lifiService.executeRoute(quote, CONFIG.userId);

    if (result?.transactionHash) {
      await transactionHistoryService.updateTransactionHash(transactionId, result.transactionHash);
      console.log(`✅ Swap executed: ${result.transactionHash}`);
      console.log(`   View on Arbiscan: https://arbiscan.io/tx/${result.transactionHash}`);
      
      // Mark as completed
      await transactionHistoryService.completeTransaction(transactionId, {
        outputAmount: estimatedETH.toString(),
        actualGasUsed: result.gasUsed?.toString(),
        blockNumber: result.blockNumber?.toString(),
      });
      
      console.log("\\n✅ Arbitrum wallet funded with ETH for gas fees!");
      console.log("   You can now run bridge transactions on Arbitrum");
      
    } else {
      throw new Error("No transaction hash received");
    }

  } catch (error) {
    console.error("❌ Failed to fund Arbitrum ETH:", error.message);
    
    if (transactionId) {
      try {
        await transactionHistoryService.failTransaction(transactionId, error.message);
      } catch (dbError) {
        console.error("Failed to mark transaction as failed:", dbError.message);
      }
    }
  }
}

fundArbitrumETH();
