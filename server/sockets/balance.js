import { logger } from "../lib/cloudwatch-logger.js";
import balanceService from "../services/balanceService.js";
import tokenPurchaseService from "../services/tokenPurchaseService.js";

/**
 * Setup Balance namespace for real-time balance updates and transaction monitoring
 * Handles Phase 4A WebSocket events for balance checking and transaction status
 */
export function setupBalanceNamespace(io) {
  const balanceNamespace = io.of("/balance");

  balanceNamespace.on("connection", (socket) => {
    const userAddress = socket.userAddress; // From auth middleware

    logger.info("User connected to balance namespace", {
      component: "BalanceNamespace",
      socketId: socket.id,
      userAddress,
    });

    // Event: Check balances across all chains
    socket.on("check-all-balances", async (data) => {
      try {
        const { userAddress: requestedAddress } = data;

        // Security: Only allow users to check their own balances
        if (requestedAddress?.toLowerCase() !== userAddress?.toLowerCase()) {
          socket.emit("error", {
            event: "check-all-balances",
            message: "Unauthorized: Can only check own balances",
          });
          return;
        }

        logger.info("Checking balances for user", {
          component: "BalanceNamespace",
          userAddress,
          socketId: socket.id,
        });

        const totalBalance =
          await balanceService.getTotalUSDCBalance(userAddress);

        socket.emit("balance-update", {
          userAddress,
          balances: totalBalance.balances.reduce((acc, chain) => {
            acc[chain.chainId.toString()] = {
              balance: chain.balance,
              chainName: chain.chainName,
              chainKey: chain.chainKey,
              lastUpdated: chain.lastUpdated,
              error: chain.error,
            };
            return acc;
          }, {}),
          totalBalance: totalBalance.formatted,
          totalRaw: totalBalance.total.toString(),
        });

        logger.debug("Balance update sent", {
          component: "BalanceNamespace",
          userAddress,
          totalBalance: totalBalance.formatted,
        });
      } catch (error) {
        logger.error("Failed to check balances", {
          error: error.message,
          component: "BalanceNamespace",
          userAddress,
          socketId: socket.id,
        });

        socket.emit("error", {
          event: "check-all-balances",
          message: "Failed to check balances",
          error: error.message,
        });
      }
    });

    // Event: Get purchase quote
    socket.on("get-purchase-quote", async (data) => {
      try {
        const { tokenAddress, tokenChainId, usdcAmount } = data;

        if (!tokenAddress || !tokenChainId || !usdcAmount) {
          socket.emit("error", {
            event: "get-purchase-quote",
            message:
              "Missing required fields: tokenAddress, tokenChainId, usdcAmount",
          });
          return;
        }

        logger.info("Getting purchase quote", {
          component: "BalanceNamespace",
          userAddress,
          tokenAddress,
          tokenChainId,
          usdcAmount,
        });

        const quote = await tokenPurchaseService.getPurchaseQuote(
          tokenAddress,
          tokenChainId,
          usdcAmount,
          userAddress,
        );

        socket.emit("purchase-quote", {
          tokenAddress,
          tokenChainId,
          usdcAmount,
          quote,
        });

        logger.debug("Purchase quote sent", {
          component: "BalanceNamespace",
          userAddress,
          tokenAddress,
          success: quote.success,
        });
      } catch (error) {
        logger.error("Failed to get purchase quote", {
          error: error.message,
          component: "BalanceNamespace",
          userAddress,
          data,
        });

        socket.emit("error", {
          event: "get-purchase-quote",
          message: "Failed to get purchase quote",
          error: error.message,
        });
      }
    });

    // Event: Execute token purchase (Phase 4A - same chain only)
    socket.on("execute-token-purchase", async (data) => {
      try {
        const { tokenAddress, tokenChainId, usdcAmount } = data;

        if (!tokenAddress || !tokenChainId || !usdcAmount) {
          socket.emit("error", {
            event: "execute-token-purchase",
            message:
              "Missing required fields: tokenAddress, tokenChainId, usdcAmount",
          });
          return;
        }

        logger.info("Executing token purchase", {
          component: "BalanceNamespace",
          userAddress,
          tokenAddress,
          tokenChainId,
          usdcAmount,
        });

        // Emit purchase started status
        socket.emit("purchase-status", {
          tokenAddress,
          tokenChainId,
          status: "started",
          message: "Initiating token purchase...",
        });

        const result = await tokenPurchaseService.executeTokenPurchase(
          tokenAddress,
          tokenChainId,
          usdcAmount,
          userAddress,
        );

        if (result.success) {
          // Emit success status
          socket.emit("purchase-status", {
            tokenAddress,
            tokenChainId,
            status: "completed",
            transactionId: result.transactionId,
            txHash: result.txHash,
            inputAmount: result.inputAmount,
            outputAmount: result.outputAmount,
            message: "Token purchase completed successfully!",
          });

          // Trigger balance refresh
          socket.emit("balance-refresh-needed", {
            userAddress,
            reason: "purchase_completed",
          });

          logger.info("Token purchase completed successfully", {
            component: "BalanceNamespace",
            userAddress,
            tokenAddress,
            transactionId: result.transactionId,
            txHash: result.txHash,
          });
        } else {
          // Emit failure status
          socket.emit("purchase-status", {
            tokenAddress,
            tokenChainId,
            status: "failed",
            transactionId: result.transactionId,
            error: result.error,
            message: `Token purchase failed: ${result.error}`,
          });

          logger.warn("Token purchase failed", {
            component: "BalanceNamespace",
            userAddress,
            tokenAddress,
            error: result.error,
          });
        }
      } catch (error) {
        logger.error("Failed to execute token purchase", {
          error: error.message,
          component: "BalanceNamespace",
          userAddress,
          data,
        });

        socket.emit("purchase-status", {
          tokenAddress: data.tokenAddress,
          tokenChainId: data.tokenChainId,
          status: "failed",
          error: error.message,
          message: `Purchase execution failed: ${error.message}`,
        });
      }
    });

    // Event: Validate purchase viability
    socket.on("validate-purchase", async (data) => {
      try {
        const { tokenAddress, tokenChainId, usdcAmount } = data;

        if (!tokenAddress || !tokenChainId || !usdcAmount) {
          socket.emit("error", {
            event: "validate-purchase",
            message:
              "Missing required fields: tokenAddress, tokenChainId, usdcAmount",
          });
          return;
        }

        logger.info("Validating purchase viability", {
          component: "BalanceNamespace",
          userAddress,
          tokenAddress,
          tokenChainId,
          usdcAmount,
        });

        const viability = await tokenPurchaseService.validatePurchaseViability(
          tokenAddress,
          tokenChainId,
          usdcAmount,
          userAddress,
        );

        socket.emit("purchase-validation", {
          tokenAddress,
          tokenChainId,
          usdcAmount,
          viability,
        });

        logger.debug("Purchase validation sent", {
          component: "BalanceNamespace",
          userAddress,
          tokenAddress,
          viable: viability.viable,
          strategy: viability.strategy,
        });
      } catch (error) {
        logger.error("Failed to validate purchase", {
          error: error.message,
          component: "BalanceNamespace",
          userAddress,
          data,
        });

        socket.emit("error", {
          event: "validate-purchase",
          message: "Failed to validate purchase",
          error: error.message,
        });
      }
    });

    // Event: Determine purchase strategy (Phase 4B)
    socket.on("determine-purchase-strategy", async (data) => {
      try {
        const { token, usdcAmount } = data;

        if (!token || !usdcAmount) {
          socket.emit("error", {
            event: "determine-purchase-strategy",
            message: "Missing required fields: token, usdcAmount",
          });
          return;
        }

        logger.info("Determining purchase strategy", {
          component: "BalanceNamespace",
          userAddress,
          tokenAddress: token.address,
          tokenChain: token.chain_id,
          usdcAmount,
        });

        const strategy = await tokenPurchaseService.determinePurchaseStrategy(
          token,
          usdcAmount,
          userAddress,
        );

        socket.emit("purchase-strategy", {
          token,
          usdcAmount,
          strategy,
        });

        logger.debug("Purchase strategy determined", {
          component: "BalanceNamespace",
          userAddress,
          tokenAddress: token.address,
          strategy: strategy.strategy,
        });
      } catch (error) {
        logger.error("Failed to determine purchase strategy", {
          error: error.message,
          component: "BalanceNamespace",
          userAddress,
          data,
        });

        socket.emit("error", {
          event: "determine-purchase-strategy",
          message: "Failed to determine purchase strategy",
          error: error.message,
        });
      }
    });

    // Event: Execute cross-chain purchase (Phase 4B)
    socket.on("execute-cross-chain-purchase", async (data) => {
      try {
        const { token, purchaseStrategy } = data;

        if (!token || !purchaseStrategy) {
          socket.emit("error", {
            event: "execute-cross-chain-purchase",
            message: "Missing required fields: token, purchaseStrategy",
          });
          return;
        }

        logger.info("Executing cross-chain purchase", {
          component: "BalanceNamespace",
          userAddress,
          tokenAddress: token.address,
          strategy: purchaseStrategy.strategy,
          sourceChain: purchaseStrategy.sourceChain,
          targetChain: purchaseStrategy.targetChain,
        });

        // Emit purchase started status
        socket.emit("cross-chain-purchase-status", {
          token,
          status: "started",
          message: "Initiating cross-chain token purchase...",
          step: "preparation",
        });

        const result = await tokenPurchaseService.executeCrossChainPurchase(
          token,
          purchaseStrategy,
          userAddress,
        );

        if (result.success) {
          // Emit bridge completion status
          socket.emit("cross-chain-purchase-status", {
            token,
            status: "bridging",
            transactionId: result.transactionId,
            bridgeTxHash: result.bridgeTransactionHash,
            message:
              "Bridge transaction completed. Waiting for completion to execute swap...",
            step: "bridging",
            estimatedCompletion: result.estimatedCompletionTime,
          });

          logger.info("Cross-chain purchase bridge completed", {
            component: "BalanceNamespace",
            userAddress,
            transactionId: result.transactionId,
            bridgeTxHash: result.bridgeTransactionHash,
          });
        } else {
          // Emit failure status
          socket.emit("cross-chain-purchase-status", {
            token,
            status: "failed",
            transactionId: result.transactionId,
            error: result.error,
            message: `Cross-chain purchase failed: ${result.error}`,
            step: "failed",
          });

          logger.warn("Cross-chain purchase failed", {
            component: "BalanceNamespace",
            userAddress,
            tokenAddress: token.address,
            error: result.error,
          });
        }
      } catch (error) {
        logger.error("Failed to execute cross-chain purchase", {
          error: error.message,
          component: "BalanceNamespace",
          userAddress,
          data,
        });

        socket.emit("cross-chain-purchase-status", {
          token: data.token,
          status: "failed",
          error: error.message,
          message: `Cross-chain purchase execution failed: ${error.message}`,
          step: "failed",
        });
      }
    });

    // Event: Get transaction history
    socket.on("get-transaction-history", async (data) => {
      try {
        const { limit = 50, offset = 0, status, chainId } = data || {};

        logger.info("Getting transaction history", {
          component: "BalanceNamespace",
          userAddress,
          limit,
          offset,
          status,
          chainId,
        });

        const transactions =
          await tokenPurchaseService.getUserTransactionHistory(userAddress, {
            limit,
            offset,
            status,
            chainId,
          });

        socket.emit("transaction-history", {
          transactions,
          totalCount: transactions.length, // In Phase 4A, we don't have total count optimization
          userAddress,
          filters: { status, chainId },
        });

        logger.debug("Transaction history sent", {
          component: "BalanceNamespace",
          userAddress,
          transactionCount: transactions.length,
        });
      } catch (error) {
        logger.error("Failed to get transaction history", {
          error: error.message,
          component: "BalanceNamespace",
          userAddress,
          data,
        });

        socket.emit("error", {
          event: "get-transaction-history",
          message: "Failed to get transaction history",
          error: error.message,
        });
      }
    });

    // Event: Subscribe to transaction updates
    socket.on("subscribe-transaction-updates", async (data) => {
      try {
        const { transactionId } = data || {};

        if (transactionId) {
          // Join specific transaction room for updates
          socket.join(`transaction-${transactionId}`);

          logger.info("Subscribed to transaction updates", {
            component: "BalanceNamespace",
            userAddress,
            transactionId,
            socketId: socket.id,
          });
        } else {
          // Subscribe to all user transactions
          socket.join(`user-transactions-${userAddress}`);

          logger.info("Subscribed to user transaction updates", {
            component: "BalanceNamespace",
            userAddress,
            socketId: socket.id,
          });
        }

        socket.emit("subscription-confirmed", {
          event: "transaction-updates",
          transactionId,
          userAddress,
        });
      } catch (error) {
        logger.error("Failed to subscribe to transaction updates", {
          error: error.message,
          component: "BalanceNamespace",
          userAddress,
          data,
        });

        socket.emit("error", {
          event: "subscribe-transaction-updates",
          message: "Failed to subscribe to updates",
          error: error.message,
        });
      }
    });

    // Event: Refresh balance cache (force update)
    socket.on("refresh-balance-cache", async (data) => {
      try {
        logger.info("Refreshing balance cache", {
          component: "BalanceNamespace",
          userAddress,
          socketId: socket.id,
        });

        await balanceService.clearBalanceCache(userAddress);

        // Get fresh balances
        const totalBalance =
          await balanceService.getTotalUSDCBalance(userAddress);

        socket.emit("balance-update", {
          userAddress,
          balances: totalBalance.balances.reduce((acc, chain) => {
            acc[chain.chainId.toString()] = {
              balance: chain.balance,
              chainName: chain.chainName,
              chainKey: chain.chainKey,
              lastUpdated: new Date().toISOString(),
              error: chain.error,
            };
            return acc;
          }, {}),
          totalBalance: totalBalance.formatted,
          totalRaw: totalBalance.total.toString(),
          refreshed: true,
        });

        logger.debug("Balance cache refreshed", {
          component: "BalanceNamespace",
          userAddress,
          totalBalance: totalBalance.formatted,
        });
      } catch (error) {
        logger.error("Failed to refresh balance cache", {
          error: error.message,
          component: "BalanceNamespace",
          userAddress,
        });

        socket.emit("error", {
          event: "refresh-balance-cache",
          message: "Failed to refresh balance cache",
          error: error.message,
        });
      }
    });

    // Event: Start enhanced token purchase flow (Phase 4C)
    socket.on("start-token-purchase", async (data) => {
      try {
        const { tokenAddress, chainId, amount } = data;

        if (!tokenAddress || !chainId || !amount) {
          socket.emit("purchase-failed", {
            errorMessage: "Missing required fields: tokenAddress, chainId, amount",
            failedStep: "checking_balance",
            retryable: true,
          });
          return;
        }

        logger.info("Starting enhanced token purchase flow", {
          component: "BalanceNamespace",
          userAddress,
          tokenAddress,
          chainId,
          amount,
          socketId: socket.id,
        });

        // Step 1: Check balance
        socket.emit("purchase-progress", {
          currentStep: "checking_balance",
          stepData: {
            checking_balance: {
              availableBalance: amount,
              requiredBalance: amount,
              isMultiChain: false,
            },
            preparing_quote: {},
            bridging_usdc: {},
            waiting_settlement: {},
            swapping_token: {},
            completed: {},
            failed: {},
          },
          transactions: [],
        });

        // Simulate checking balance with delay
        await new Promise(resolve => setTimeout(resolve, 1000));

        logger.info("Getting purchase quote", {
          component: "BalanceNamespace",
          tokenAddress,
          chainId,
          amount,
          userAddress,
        });

        const quote = await tokenPurchaseService.getPurchaseQuote(
          tokenAddress,
          chainId,
          amount,
          userAddress,
        );

        logger.info("Purchase quote result", {
          component: "BalanceNamespace",
          success: quote.success,
          error: quote.error,
          quoteData: quote.success ? { sourceChainId: quote.sourceChainId, isCrossChain: quote.isCrossChain } : null,
        });

        if (!quote.success) {
          logger.error("Purchase quote failed", {
            component: "BalanceNamespace",
            error: quote.error,
            tokenAddress,
            chainId,
            amount,
            userAddress,
          });
          
          socket.emit("purchase-failed", {
            errorMessage: quote.error || 'Failed to get purchase quote',
            failedStep: "checking_balance",
            retryable: true,
          });
          return;
        }

        // Step 2: Preparing quote
        socket.emit("purchase-progress", {
          currentStep: "preparing_quote",
          stepData: {
            checking_balance: {
              availableBalance: amount,
              requiredBalance: amount,
              isMultiChain: quote.isCrossChain || false,
            },
            preparing_quote: {
              sourceChainId: quote.sourceChainId,
              sourceChainName: quote.sourceChainName,
              bridgeRequired: quote.isCrossChain || false,
              estimatedGas: quote.estimatedGas,
              slippage: "10%",
            },
            bridging_usdc: {},
            waiting_settlement: {},
            swapping_token: {},
            completed: {},
            failed: {},
          },
          transactions: [],
        });

        // Simulate quote preparation
        await new Promise(resolve => setTimeout(resolve, 1500));

        // If cross-chain, show bridging step
        if (quote.isCrossChain) {
          socket.emit("purchase-progress", {
            currentStep: "bridging_usdc",
            stepData: {
              checking_balance: { isMultiChain: true },
              preparing_quote: { bridgeRequired: true, sourceChainName: quote.sourceChainName },
              bridging_usdc: {
                fromChain: quote.sourceChainName,
                toChain: quote.targetChainName,
                amount: amount,
                bridgeProvider: "Stargate V2",
                estimatedTime: "60 seconds",
              },
              waiting_settlement: {},
              swapping_token: {},
              completed: {},
              failed: {},
            },
            transactions: [{
              id: `bridge-${Date.now()}`,
              type: 'bridge',
              status: 'pending',
              chainId: quote.sourceChainId,
              chainName: quote.sourceChainName,
              amount: amount,
              tokenSymbol: 'USDC',
              timestamp: new Date(),
            }],
          });

          // Simulate bridging
          await new Promise(resolve => setTimeout(resolve, 2000));

          // Bridge completed, now wait for settlement
          socket.emit("purchase-progress", {
            currentStep: "waiting_settlement",
            stepData: {
              checking_balance: { isMultiChain: true },
              preparing_quote: { bridgeRequired: true },
              bridging_usdc: { 
                fromChain: quote.sourceChainName,
                toChain: quote.targetChainName,
                amount: amount,
              },
              waiting_settlement: {
                timeRemaining: 60,
                totalWaitTime: 60,
              },
              swapping_token: {},
              completed: {},
              failed: {},
            },
            transactions: [{
              id: `bridge-${Date.now()}`,
              type: 'bridge',
              status: 'completed',
              chainId: quote.sourceChainId,
              chainName: quote.sourceChainName,
              amount: amount,
              tokenSymbol: 'USDC',
              timestamp: new Date(),
              hash: `0x${Math.random().toString(16).substr(2, 8)}...`,
              blockExplorerUrl: `https://etherscan.io`,
            }],
          });

          // Countdown from 60 seconds
          for (let i = 59; i >= 0; i--) {
            await new Promise(resolve => setTimeout(resolve, 1000));
            socket.emit("purchase-progress", {
              currentStep: "waiting_settlement",
              stepData: {
                checking_balance: { isMultiChain: true },
                preparing_quote: { bridgeRequired: true },
                bridging_usdc: { 
                  fromChain: quote.sourceChainName,
                  toChain: quote.targetChainName,
                  amount: amount,
                },
                waiting_settlement: {
                  timeRemaining: i,
                  totalWaitTime: 60,
                },
                swapping_token: {},
                completed: {},
                failed: {},
              },
              transactions: [{
                id: `bridge-${Date.now()}`,
                type: 'bridge',
                status: 'completed',
                chainId: quote.sourceChainId,
                chainName: quote.sourceChainName,
                amount: amount,
                tokenSymbol: 'USDC',
                timestamp: new Date(),
                hash: `0x${Math.random().toString(16).substr(2, 8)}...`,
                blockExplorerUrl: `https://etherscan.io`,
              }],
            });
          }
        }

        // Step 3: Swapping token
        socket.emit("purchase-progress", {
          currentStep: "swapping_token",
          stepData: {
            checking_balance: { isMultiChain: quote.isCrossChain },
            preparing_quote: { bridgeRequired: quote.isCrossChain },
            bridging_usdc: quote.isCrossChain ? { 
              fromChain: quote.sourceChainName,
              toChain: quote.targetChainName,
              amount: amount,
            } : {},
            waiting_settlement: quote.isCrossChain ? { timeRemaining: 0 } : {},
            swapping_token: {
              tokenSymbol: quote.tokenSymbol || "TOKEN",
              expectedAmount: quote.expectedTokenAmount || "1000",
              swapProvider: "LiFi",
            },
            completed: {},
            failed: {},
          },
          transactions: [
            ...(quote.isCrossChain ? [{
              id: `bridge-${Date.now()}`,
              type: 'bridge',
              status: 'completed',
              chainId: quote.sourceChainId,
              chainName: quote.sourceChainName,
              amount: amount,
              tokenSymbol: 'USDC',
              timestamp: new Date(),
              hash: `0x${Math.random().toString(16).substr(2, 8)}...`,
              blockExplorerUrl: `https://etherscan.io`,
            }] : []),
            {
              id: `swap-${Date.now()}`,
              type: 'swap',
              status: 'pending',
              chainId: chainId,
              chainName: quote.targetChainName || "Ethereum",
              amount: amount,
              tokenSymbol: 'USDC',
              timestamp: new Date(),
            }
          ],
        });

        // Execute the actual purchase
        try {
          const result = await tokenPurchaseService.executeTokenPurchase(
            tokenAddress,
            chainId,
            amount,
            userAddress,
          );

          if (result.success) {
            // Step 4: Completed
            socket.emit("purchase-completed", {
              finalAmount: result.outputAmount || "1000",
              totalCost: amount,
              transactionHash: result.txHash,
              blockExplorerUrl: `https://etherscan.io/tx/${result.txHash}`,
            });

            socket.emit("purchase-progress", {
              currentStep: "completed",
              stepData: {
                checking_balance: { isMultiChain: quote.isCrossChain },
                preparing_quote: { bridgeRequired: quote.isCrossChain },
                bridging_usdc: quote.isCrossChain ? { 
                  fromChain: quote.sourceChainName,
                  toChain: quote.targetChainName,
                  amount: amount,
                } : {},
                waiting_settlement: quote.isCrossChain ? { timeRemaining: 0 } : {},
                swapping_token: {
                  tokenSymbol: quote.tokenSymbol || "TOKEN",
                  expectedAmount: quote.expectedTokenAmount || "1000",
                },
                completed: {
                  finalAmount: result.outputAmount || "1000",
                  totalCost: amount,
                  transactionHash: result.txHash,
                  blockExplorerUrl: `https://etherscan.io/tx/${result.txHash}`,
                },
                failed: {},
              },
              transactions: [
                ...(quote.isCrossChain ? [{
                  id: `bridge-${Date.now()}`,
                  type: 'bridge',
                  status: 'completed',
                  chainId: quote.sourceChainId,
                  chainName: quote.sourceChainName,
                  amount: amount,
                  tokenSymbol: 'USDC',
                  timestamp: new Date(),
                  hash: `0x${Math.random().toString(16).substr(2, 8)}...`,
                  blockExplorerUrl: `https://etherscan.io`,
                }] : []),
                {
                  id: `swap-${Date.now()}`,
                  type: 'swap',
                  status: 'completed',
                  chainId: chainId,
                  chainName: quote.targetChainName || "Ethereum",
                  amount: result.outputAmount || "1000",
                  tokenSymbol: quote.tokenSymbol || "TOKEN",
                  timestamp: new Date(),
                  hash: result.txHash,
                  blockExplorerUrl: `https://etherscan.io/tx/${result.txHash}`,
                }
              ],
            });

            logger.info("Enhanced token purchase completed successfully", {
              component: "BalanceNamespace",
              userAddress,
              tokenAddress,
              chainId,
              transactionHash: result.txHash,
              socketId: socket.id,
            });

          } else {
            throw new Error(result.error || "Purchase failed");
          }

        } catch (swapError) {
          socket.emit("purchase-failed", {
            errorMessage: swapError.message,
            failedStep: "swapping_token",
            retryable: true,
          });

          logger.error("Token swap failed in enhanced purchase flow", {
            error: swapError.message,
            component: "BalanceNamespace",
            userAddress,
            tokenAddress,
            chainId,
            socketId: socket.id,
          });
        }

      } catch (error) {
        logger.error("Failed to execute enhanced token purchase", {
          error: error.message,
          component: "BalanceNamespace",
          userAddress,
          data,
          socketId: socket.id,
        });

        socket.emit("purchase-failed", {
          errorMessage: error.message,
          failedStep: "preparing_quote",
          retryable: true,
        });
      }
    });

    // Handle disconnection
    socket.on("disconnect", (reason) => {
      logger.info("User disconnected from balance namespace", {
        component: "BalanceNamespace",
        socketId: socket.id,
        userAddress,
        reason,
      });
    });

    // ====== AI TOKEN PURCHASE EVENTS ======
    
    // Event: AI Purchase Started
    socket.on("ai-purchase-started", async (data) => {
      try {
        const { tokenSymbol, amountUSD, strategy, estimatedDuration } = data;

        logger.info("AI purchase started", {
          component: "BalanceNamespace",
          userAddress,
          tokenSymbol,
          amountUSD,
          strategy,
          socketId: socket.id,
        });

        // Broadcast to user's clients
        socket.emit("ai-token-purchase-started", {
          type: "ai-token-purchase-started",
          data: {
            tokenSymbol,
            amountUSD,
            strategy,
            estimatedDuration,
            timestamp: new Date().toISOString()
          }
        });

      } catch (error) {
        logger.error("AI purchase start failed", {
          error: error.message,
          component: "BalanceNamespace",
          userAddress,
          socketId: socket.id,
        });

        socket.emit("ai-purchase-failed", {
          type: "ai-purchase-failed",
          data: {
            error: "Failed to start AI purchase",
            step: "initialization",
            retryable: false
          }
        });
      }
    });

    // Event: AI Purchase Progress Update
    socket.on("ai-purchase-progress", async (data) => {
      try {
        const { step, message, progress, txHash, blockExplorer } = data;

        logger.debug("AI purchase progress update", {
          component: "BalanceNamespace",
          userAddress,
          step,
          progress,
          socketId: socket.id,
        });

        // Broadcast progress to user's clients
        socket.emit("ai-purchase-progress", {
          type: "ai-purchase-progress",
          data: {
            step,
            message,
            progress,
            txHash,
            blockExplorer,
            timestamp: new Date().toISOString()
          }
        });

      } catch (error) {
        logger.error("AI purchase progress update failed", {
          error: error.message,
          component: "BalanceNamespace",
          userAddress,
          socketId: socket.id,
        });
      }
    });

    // Event: AI Purchase Completed
    socket.on("ai-purchase-completed", async (data) => {
      try {
        const { 
          success, 
          tokenSymbol, 
          amountReceived, 
          amountPaid, 
          txHash, 
          transactionId,
          executionTime 
        } = data;

        logger.info("AI purchase completed", {
          component: "BalanceNamespace",
          userAddress,
          success,
          tokenSymbol,
          amountReceived,
          transactionId,
          socketId: socket.id,
        });

        if (success) {
          socket.emit("ai-purchase-completed", {
            type: "ai-purchase-completed",
            data: {
              success: true,
              tokenSymbol,
              amountReceived,
              amountPaid,
              txHash,
              transactionId,
              executionTime,
              timestamp: new Date().toISOString()
            }
          });

          // Also emit balance update
          try {
            const updatedBalances = await balanceService.getTotalUSDCBalance(userAddress);
            socket.emit("balance-update", {
              userAddress,
              balances: updatedBalances.balances.reduce((acc, chain) => {
                acc[chain.chainId.toString()] = {
                  balance: chain.balance,
                  chainName: chain.chainName,
                  chainKey: chain.chainKey,
                };
                return acc;
              }, {}),
              totalBalance: updatedBalances.totalBalance,
              timestamp: new Date().toISOString()
            });
          } catch (balanceError) {
            logger.error("Failed to update balances after AI purchase", {
              error: balanceError.message,
              component: "BalanceNamespace",
              userAddress,
            });
          }

        } else {
          socket.emit("ai-purchase-failed", {
            type: "ai-purchase-failed",
            data: {
              error: data.error || "Purchase execution failed",
              step: data.step || "execution",
              retryable: data.retryable || false,
              timestamp: new Date().toISOString()
            }
          });
        }

      } catch (error) {
        logger.error("AI purchase completion handling failed", {
          error: error.message,
          component: "BalanceNamespace",
          userAddress,
          socketId: socket.id,
        });

        socket.emit("ai-purchase-failed", {
          type: "ai-purchase-failed",
          data: {
            error: "Failed to process purchase completion",
            step: "completion",
            retryable: false
          }
        });
      }
    });

    // Handle errors
    socket.on("error", (error) => {
      logger.error("Socket error in balance namespace", {
        error: error.message,
        component: "BalanceNamespace",
        socketId: socket.id,
        userAddress,
      });
    });
  });

  return balanceNamespace;
}

/**
 * Emit transaction update to subscribed clients
 * Called by services when transaction status changes
 */
export function emitTransactionUpdate(
  io,
  transactionId,
  userAddress,
  updateData,
) {
  const balanceNamespace = io.of("/balance");

  // Emit to specific transaction room
  balanceNamespace
    .to(`transaction-${transactionId}`)
    .emit("transaction-update", {
      transactionId,
      userAddress,
      ...updateData,
    });

  // Emit to user's general transaction room
  balanceNamespace
    .to(`user-transactions-${userAddress}`)
    .emit("transaction-update", {
      transactionId,
      userAddress,
      ...updateData,
    });

  logger.debug("Transaction update emitted", {
    component: "BalanceNamespace",
    transactionId,
    userAddress,
    updateData,
  });
}

/**
 * Emit balance update to user
 * Called when balance changes are detected
 */
export function emitBalanceUpdate(io, userAddress, balanceData) {
  const balanceNamespace = io.of("/balance");

  balanceNamespace
    .to(`user-transactions-${userAddress}`)
    .emit("balance-update", {
      userAddress,
      ...balanceData,
    });

  logger.debug("Balance update emitted", {
    component: "BalanceNamespace",
    userAddress,
    balanceData,
  });
}
