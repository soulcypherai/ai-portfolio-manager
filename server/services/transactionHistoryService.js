import pool from '../db/index.js';
import { logger } from '../lib/cloudwatch-logger.js';

/**
 * Transaction History Service
 * Handles recording and tracking of token swaps and bridge transactions
 */
class TransactionHistoryService {
  /**
   * Create a new transaction record
   */
  async createTransaction(transactionData) {
    const client = await pool.connect();
    try {
      const {
        userId, // Not stored in DB, just for logging
        userAddress,
        transactionType, // 'swap', 'bridge'
        tokenAddress = null,
        tokenSymbol = null,
        tokenName = null,
        tokenChainId,
        inputAmount,
        sourceChainId = null,
        destinationChainId = null,
        quoteData = null,
        metadata = null
      } = transactionData;

      const result = await client.query(
        `
        INSERT INTO "TransactionHistory" (
          user_address, transaction_type, token_address, token_symbol, token_name, 
          token_chain_id, input_amount, source_chain_id, destination_chain_id,
          status, quote_data, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW(), NOW())
        RETURNING id
        `,
        [
          userAddress.toLowerCase(),
          transactionType,
          tokenAddress ? tokenAddress.toLowerCase() : null,
          tokenSymbol,
          tokenName,
          tokenChainId,
          inputAmount,
          sourceChainId,
          destinationChainId,
          'pending',
          quoteData ? JSON.stringify(quoteData) : null
        ]
      );

      const transactionId = result.rows[0].id;

      logger.info('Transaction record created', {
        component: 'TransactionHistoryService',
        transactionId,
        userId,
        userAddress,
        transactionType,
        inputAmount
      });

      return transactionId;
    } catch (error) {
      logger.error('Failed to create transaction record', {
        component: 'TransactionHistoryService',
        error: error.message,
        transactionData
      });
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Update transaction with hash and set to processing status
   */
  async updateTransactionHash(transactionId, txHash) {
    try {
      await pool.query(
        `
        UPDATE "TransactionHistory" 
        SET status = 'processing', source_tx_hash = $1, updated_at = NOW()
        WHERE id = $2
        `,
        [txHash, transactionId]
      );

      logger.info('Transaction hash updated', {
        component: 'TransactionHistoryService',
        transactionId,
        txHash
      });
    } catch (error) {
      logger.error('Failed to update transaction hash', {
        component: 'TransactionHistoryService',
        error: error.message,
        transactionId,
        txHash
      });
      throw error;
    }
  }

  /**
   * Complete transaction with final details
   */
  async completeTransaction(transactionId, completionData) {
    try {
      const {
        outputAmount = null,
        actualGasUsed = null,
        blockNumber = null,
        destinationTxHash = null,
        gasUsed = null,
        errorMessage = null
      } = completionData;

      const status = errorMessage ? 'failed' : 'completed';

      await pool.query(
        `
        UPDATE "TransactionHistory" 
        SET status = $1, output_amount = $2, gas_fee = $3, 
            destination_tx_hash = $4, completed_at = NOW(), updated_at = NOW(),
            error_message = $5
        WHERE id = $6
        `,
        [status, outputAmount, actualGasUsed || gasUsed, destinationTxHash, errorMessage, transactionId]
      );

      logger.info('Transaction completed', {
        component: 'TransactionHistoryService',
        transactionId,
        status,
        outputAmount,
        actualGasUsed
      });
    } catch (error) {
      logger.error('Failed to complete transaction', {
        component: 'TransactionHistoryService',
        error: error.message,
        transactionId,
        completionData
      });
      throw error;
    }
  }

  /**
   * Mark transaction as failed
   */
  async failTransaction(transactionId, errorMessage) {
    try {
      await pool.query(
        `
        UPDATE "TransactionHistory" 
        SET status = 'failed', error_message = $1, completed_at = NOW(), updated_at = NOW()
        WHERE id = $2
        `,
        [errorMessage, transactionId]
      );

      logger.warn('Transaction marked as failed', {
        component: 'TransactionHistoryService',
        transactionId,
        errorMessage
      });
    } catch (error) {
      logger.error('Failed to mark transaction as failed', {
        component: 'TransactionHistoryService',
        error: error.message,
        transactionId,
        errorMessage
      });
      throw error;
    }
  }

  /**
   * Get user's transaction history
   */
  async getUserTransactionHistory(userAddress, limit = 50, offset = 0) {
    try {
      const result = await pool.query(
        `
        SELECT *
        FROM "TransactionHistory"
        WHERE user_address = $1
        ORDER BY created_at DESC
        LIMIT $2 OFFSET $3
        `,
        [userAddress.toLowerCase(), limit, offset]
      );

      return result.rows;
    } catch (error) {
      logger.error('Failed to get user transaction history', {
        component: 'TransactionHistoryService',
        error: error.message,
        userAddress
      });
      throw error;
    }
  }

  /**
   * Get transaction by ID
   */
  async getTransaction(transactionId) {
    try {
      const result = await pool.query(
        `
        SELECT *
        FROM "TransactionHistory"
        WHERE id = $1
        `,
        [transactionId]
      );

      return result.rows[0] || null;
    } catch (error) {
      logger.error('Failed to get transaction', {
        component: 'TransactionHistoryService',
        error: error.message,
        transactionId
      });
      throw error;
    }
  }

  /**
   * Get transaction by hash
   */
  async getTransactionByHash(txHash) {
    try {
      const result = await pool.query(
        `
        SELECT *
        FROM "TransactionHistory"
        WHERE source_tx_hash = $1 OR destination_tx_hash = $1
        `,
        [txHash]
      );

      return result.rows[0] || null;
    } catch (error) {
      logger.error('Failed to get transaction by hash', {
        component: 'TransactionHistoryService',
        error: error.message,
        txHash
      });
      throw error;
    }
  }
}

// Create singleton instance
const transactionHistoryService = new TransactionHistoryService();

export default transactionHistoryService;
export { TransactionHistoryService };
