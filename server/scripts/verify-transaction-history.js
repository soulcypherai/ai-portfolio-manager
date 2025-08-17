#!/usr/bin/env node
/**
 * Verify Transaction History Records
 * Check if the recent swap transactions are recorded in the database
 */

import "dotenv/config";
import pool from "../db/index.js";

async function checkTransactionHistory() {
  try {
    console.log("🔍 Checking recent transaction records...");
    
    const result = await pool.query(`
      SELECT 
        id,
        user_address,
        transaction_type,
        token_symbol,
        input_amount,
        output_amount,
        status,
        source_tx_hash,
        gas_fee,
        created_at,
        completed_at
      FROM "TransactionHistory" 
      WHERE user_address = '0x2ca4fbeb5815725651757cf7a831815882a0bac8'
      ORDER BY created_at DESC
      LIMIT 5;
    `);
    
    if (result.rows.length === 0) {
      console.log("❌ No transaction records found for the test wallet");
      return;
    }
    
    console.log("✅ Recent transaction records:");
    console.log("=".repeat(100));
    console.log("ID | Type | Token | Amount | Status    | TX Hash                  | Gas Used | Created");
    console.log("=".repeat(100));
    
    result.rows.forEach(tx => {
      const txHash = tx.source_tx_hash ? tx.source_tx_hash.substring(0, 20) + '...' : 'N/A';
      const gasUsed = tx.gas_fee ? `${tx.gas_fee}` : 'N/A';
      const createdAt = new Date(tx.created_at).toLocaleString();
      
      console.log(`${tx.id.toString().padEnd(2)} | ${tx.transaction_type.padEnd(4)} | ${(tx.token_symbol || 'N/A').padEnd(5)} | ${(tx.input_amount || '0').padEnd(6)} | ${tx.status.padEnd(9)} | ${txHash.padEnd(24)} | ${gasUsed.padEnd(8)} | ${createdAt}`);
    });
    
    console.log("=".repeat(100));
    console.log(`✅ Found ${result.rows.length} transaction record(s) for the test wallet`);
    
    // Check if the most recent transaction is the swap we just did
    const latestTx = result.rows[0];
    if (latestTx && latestTx.transaction_type === 'swap' && latestTx.status === 'completed') {
      console.log(`\n🎯 Latest transaction verification:`);
      console.log(`   • Transaction ID: ${latestTx.id}`);
      console.log(`   • Type: ${latestTx.transaction_type}`);
      console.log(`   • Input Amount: ${latestTx.input_amount} USDC`);
      console.log(`   • Output Token: ${latestTx.token_symbol || 'ETH'}`);
      console.log(`   • Status: ${latestTx.status}`);
      console.log(`   • Gas Used: ${latestTx.gas_fee || 'N/A'}`);
      console.log(`   • Transaction Hash: ${latestTx.source_tx_hash || 'N/A'}`);
      console.log(`   ✅ Transaction successfully logged to database!`);
    }
    
  } catch (error) {
    console.error("❌ Error checking transaction history:", error.message);
  } finally {
    await pool.end();
  }
}

checkTransactionHistory();
