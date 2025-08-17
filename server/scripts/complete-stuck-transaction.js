#!/usr/bin/env node
/**
 * Complete Stuck Transaction Script
 * =================================
 * 
 * Complete transaction ID 21 that got stuck in processing status
 * The bridge was successful (balance went from 0.571423 to 1.569922 USDC)
 * So we received 0.998499 USDC on Base
 */

import "dotenv/config";
import transactionHistoryService from "../services/transactionHistoryService.js";

const TRANSACTION_ID = 21;
const BRIDGE_AMOUNT = "0.998499"; // Amount received on destination
const BLOCK_NUMBER = 369174555; // From the logs
const GAS_USED = "326493"; // From the logs

async function completeStuckTransaction() {
  try {
    console.log(`🔧 Completing stuck transaction ID: ${TRANSACTION_ID}`);
    
    await transactionHistoryService.completeTransaction(TRANSACTION_ID, {
      outputAmount: BRIDGE_AMOUNT,
      actualGasUsed: GAS_USED,
      blockNumber: BLOCK_NUMBER,
      destinationTxHash: null, // Stargate bridge doesn't provide destination tx hash
    });
    
    console.log(`✅ Transaction ${TRANSACTION_ID} completed successfully`);
    console.log(`   • Output Amount: ${BRIDGE_AMOUNT} USDC`);
    console.log(`   • Block Number: ${BLOCK_NUMBER}`);
    console.log(`   • Gas Used: ${GAS_USED}`);
    
  } catch (error) {
    console.error("❌ Failed to complete transaction:", error.message);
    throw error;
  }
}

// Execute if run directly
if (import.meta.url === `file://${process.argv[1]}`) {
  completeStuckTransaction()
    .then(() => {
      console.log("🏁 Transaction completion script finished");
      process.exit(0);
    })
    .catch((error) => {
      console.error("💥 Transaction completion script failed:", error);
      process.exit(1);
    });
}

export default completeStuckTransaction;
