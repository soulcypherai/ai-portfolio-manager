import dotenv from "dotenv";
import OpenAI from "openai";

import pool from "../db/index.js";
import { systemAlerts } from "../lib/alerting.js";
import { logger } from "../lib/cloudwatch-logger.js";
import { getAvatarPersona } from "../personas/config.js";
import balanceService from "../services/balanceService.js";
import cdpWalletService from "../services/cdpWalletService.js";
import tokenPurchaseService from "../services/tokenPurchaseService.js";
import trendingTokensService from "../services/trendingTokensService.js";
import falService from "./falService.js";

dotenv.config();

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

// **Helper function for common OpenAI completion logic**
export async function createCompletion(systemPrompt, userPrompt, options = {}) {
  const {
    model = "gpt-4o-mini",
    maxTokens = 50,
    temperature = 0.8,
    personaName = null,
    stream = false,
    messages = null,
    tools = null,
    tool_choice = null,
    ...otherOptions
  } = options;

  const completionMessages = messages || [
    {
      role: "system",
      content: personaName
        ? `You are ${personaName}. ${systemPrompt}`
        : systemPrompt,
    },
    { role: "user", content: userPrompt },
  ];

  // Debug logging for vision messages
  const hasVisionContent = completionMessages.some(
    (msg) =>
      Array.isArray(msg.content) &&
      msg.content.some((item) => item.type === "image_url"),
  );

  if (hasVisionContent) {
    logger.info("[VISION] Sending vision request to OpenAI", {
      model,
      messageCount: completionMessages.length,
      component: "createCompletion",
    });
  }

  let completion;
  try {
    const completionParams = {
      model,
      messages: completionMessages,
      max_tokens: maxTokens,
      temperature: 0.8,
      stream,
      ...otherOptions,
    };

    // Add tools if provided
    if (tools) {
      completionParams.tools = tools;
      if (tool_choice) {
        completionParams.tool_choice = tool_choice;
      }
    }

    completion = await openai.chat.completions.create(completionParams);
  } catch (apiError) {
    logger.error("[VISION] OpenAI API error", {
      error: apiError.message,
      status: apiError.status,
      data: apiError.response?.data,
      hasVisionContent,
      model,
      component: "createCompletion",
    });
    throw apiError;
  }

  if (stream) {
    return completion; // Return the stream for streaming responses
  }

  return completion.choices[0]?.message?.content?.trim();
}

// **Helper function for persona-based responses with fallbacks**
async function generatePersonaResponse(
  avatarId,
  systemPrompt,
  userPrompt,
  fallbackResponse,
  options = {},
) {
  try {
    const persona = await getAvatarPersona(avatarId);
    if (!persona) {
      return fallbackResponse;
    }

    const response = await createCompletion(systemPrompt, userPrompt, {
      ...options,
      personaName: persona.name,
    });

    return response || fallbackResponse;
  } catch (error) {
    logger.error(
      `Error generating ${options.logContext || "persona"} response`,
      {
        error: error.message,
        avatarId,
        component: "llmResponder",
      },
    );
    if (options.alertOnError) {
      systemAlerts.externalServiceError("OpenAI", error);
    }
    return fallbackResponse;
  }
}

// **Helper function for fetching conversation history across all sessions**
async function fetchConversationHistory(
  userId,
  avatarId,
  includeHistory = true,
) {
  if (!userId || !avatarId || !includeHistory) return [];

  try {
    // First, check if this is the user's first interaction with this avatar
    const countResult = await pool.query(
      `SELECT COUNT(*) as session_count 
       FROM "CallSession" 
       WHERE user_id = $1 AND avatar_id = $2 AND transcript IS NOT NULL`,
      [userId, avatarId],
    );

    const sessionCount = parseInt(countResult.rows[0]?.session_count || 0);

    // If this is their first session, return empty history for fresh start
    if (sessionCount === 0) {
      logger.info("First-time interaction detected - no history provided", {
        userId,
        avatarId,
        component: "llmResponder",
      });
      return [];
    }

    // Fetch ALL conversation history between this user and avatar
    const historyResult = await pool.query(
      `SELECT transcript, started_at 
       FROM "CallSession" 
       WHERE user_id = $1 
       AND avatar_id = $2
       AND transcript IS NOT NULL
       ORDER BY started_at ASC;`,
      [userId, avatarId],
    );

    // Combine all transcripts into a single conversation history
    let combinedHistory = [];
    let mostRecentImageMessage = null;
    let mostRecentImageIndex = -1;

    // First pass: collect all messages and find the most recent image
    for (const session of historyResult.rows) {
      if (session.transcript && Array.isArray(session.transcript)) {
        for (let i = 0; i < session.transcript.length; i++) {
          const msg = session.transcript[i];
          combinedHistory.push(msg);

          // Check if this message contains an image
          if (
            Array.isArray(msg.content) &&
            msg.content.some((item) => item.type === "image_url")
          ) {
            mostRecentImageMessage = msg;
            mostRecentImageIndex = combinedHistory.length - 1;
          }
        }
      }
    }

    // Second pass: strip out all images except the most recent one AND fix old object content
    combinedHistory = combinedHistory.map((msg, index) => {
      // Fix old workout plan messages with object content (from before the fix)
      if (
        msg.content &&
        typeof msg.content === "object" &&
        !Array.isArray(msg.content)
      ) {
        // Convert old format to string
        if (msg.content.type === "workout_plan" && msg.content.data) {
          return {
            ...msg,
            content: `Workout plan generated: ${JSON.stringify(msg.content.data)}`,
          };
        } else if (
          msg.content.type === "performance_analysis" &&
          msg.content.data
        ) {
          return {
            ...msg,
            content: `Performance analysis: ${JSON.stringify(msg.content.data)}`,
          };
        } else if (msg.content.type === "exercise_event" && msg.content.data) {
          return {
            ...msg,
            content: `Exercise event: ${JSON.stringify(msg.content.data)}`,
          };
        } else {
          // Unknown object format, convert to string
          return {
            ...msg,
            content: `[System event: ${msg.content.type || "unknown"}]`,
          };
        }
      }

      // 🛡️ SAFETY: Sanitize purchase execution messages from history
      // This prevents historical purchase executions from triggering new purchases
      if (
        msg.role === "assistant" &&
        msg.content &&
        typeof msg.content === "string" &&
        (msg.content.includes("🚀 **Purchase Initiated!**") ||
          msg.content.includes("I'm now executing your") ||
          msg.content.includes("Purchase Initiated!"))
      ) {
        return {
          ...msg,
          content: `I helped you purchase a token in our previous conversation. The transaction was processed successfully. [Historical purchase execution details removed for safety]`,
        };
      }

      // If this message contains image data and it's not the most recent image
      if (
        Array.isArray(msg.content) &&
        msg.content.some((item) => item.type === "image_url") &&
        index !== mostRecentImageIndex
      ) {
        // Keep only the text content
        const textContent = msg.content.find((item) => item.type === "text");
        if (textContent) {
          return {
            ...msg,
            content: textContent.text || textContent.content || "",
          };
        } else {
          // If no text content found, return a fallback text message
          return {
            ...msg,
            content: "[Image content removed from history]",
          };
        }
      }
      // Keep the message as-is (including the most recent image)
      // However, ensure content is properly formatted for OpenAI API
      if (Array.isArray(msg.content)) {
        // OpenAI expects multimodal content to remain as array - keep as-is
        return msg;
      }
      return msg;
    });

    logger.info("Fetched cross-session history", {
      userId,
      avatarId,
      sessionCount: historyResult.rows.length,
      messageCount: combinedHistory.length,
      hasRecentImage: mostRecentImageIndex >= combinedHistory.length - 100,
      isReturningUser: true,
      component: "llmResponder",
    });

    return combinedHistory;
  } catch (e) {
    logger.error("Error fetching conversation history", {
      error: e.message,
      userId,
      avatarId,
      component: "llmResponder",
    });
  }
  return [];
}

// **Helper function for updating conversation transcript**
async function updateTranscript(
  callSessionId,
  userMessage,
  fullResponse,
  isProactive,
) {
  if (!fullResponse || !callSessionId) return;

  try {
    let transcriptUpdate;
    if (isProactive) {
      // Only save the assistant's response for proactive messages
      transcriptUpdate = [{ role: "assistant", content: fullResponse }];
    } else {
      // Normal conversation - save both user and assistant messages
      transcriptUpdate = [
        { role: "user", content: userMessage },
        { role: "assistant", content: fullResponse },
      ];
    }

    await pool.query(
      `UPDATE "CallSession"
       SET transcript = transcript || $1::jsonb
       WHERE id = $2;`,
      [JSON.stringify(transcriptUpdate), callSessionId],
    );
    logger.info("Transcript updated", {
      callSessionId,
      isProactive,
      component: "llmResponder",
    });
  } catch (e) {
    logger.error("Error updating transcript", {
      error: e.message,
      callSessionId,
      component: "llmResponder",
    });
  }
}

// **Helper function for handling streaming responses**
async function handleStreamingResponse(
  stream,
  socket,
  avatarId,
  streamHandler,
  callSessionId = null,
  persona = null,
  userId = null,
  isProactive = false,
) {
  let fullResponse = "";
  let functionCall = null;
  let functionArgs = "";

  for await (const chunk of stream) {
    const delta = chunk.choices[0]?.delta;

    // Handle regular content
    const content = delta?.content || "";
    if (content) {
      fullResponse += content;

      // Emit streaming content to client for thinking state
      socket.emit("llm_response_chunk", {
        content,
        avatarId,
        complete: false,
      });

      // Pass chunk to the stream handler if it exists
      if (streamHandler?.onChunk) {
        await streamHandler.onChunk(content);
      }
    }

    // Handle function calls
    if (delta?.tool_calls) {
      logger.info("Tool call detected in stream", {
        toolCallsLength: delta.tool_calls.length,
        avatarId,
        component: "llmResponder",
      });

      for (const toolCall of delta.tool_calls) {
        if (toolCall.function) {
          if (toolCall.function.name) {
            functionCall = {
              name: toolCall.function.name,
              id: toolCall.id,
            };
            logger.info("Function name detected", {
              functionName: toolCall.function.name,
              avatarId,
              component: "llmResponder",
            });
          }
          if (toolCall.function.arguments) {
            functionArgs += toolCall.function.arguments;
          }
        }
      }
    }

    // Check for completion
    if (chunk.choices[0]?.finish_reason === "tool_calls" && functionCall) {
      // Parse function arguments
      let args;
      try {
        args = JSON.parse(functionArgs);
      } catch (parseError) {
        logger.error("Failed to parse function arguments", {
          error: parseError.message,
          functionArgs: functionArgs,
          component: "llmResponder",
        });

        // Check if it's multiple function calls concatenated
        if (functionArgs.includes("}{")) {
          // Extract the first valid JSON object
          const firstBrace = functionArgs.indexOf("}");
          const firstJson = functionArgs.substring(0, firstBrace + 1);
          try {
            args = JSON.parse(firstJson);
            logger.info(
              "Extracted first function call from multiple attempts",
              {
                extractedArgs: args,
                component: "llmResponder",
              },
            );
          } catch (e) {
            logger.error("Failed to extract first function call", {
              error: e.message,
              component: "llmResponder",
            });
            args = {};
          }
        } else {
          args = {};
        }
      }
      functionCall.arguments = args;

      logger.info("Function call detected", {
        functionName: functionCall.name,
        avatarId,
        callSessionId,
        component: "llmResponder",
      });

      // Handle style generation function
      if (
        functionCall.name === "generate_style_suggestion" &&
        callSessionId &&
        persona?.category === "stylist"
      ) {
        // Get the last captured image from the socket
        let lastImageUrl = getLastCapturedImage(socket);

        // If no image in current socket session, try to get from conversation history
        if (!lastImageUrl && userId && avatarId) {
          lastImageUrl = await getLastImageFromHistory(userId, avatarId);
        }

        if (lastImageUrl) {
          // Generate a unique message ID for tracking
          const generatingMessageId = `style-gen-${Date.now()}`;

          // Use the LLM's actual response if it provided one, otherwise use a fallback
          if (!fullResponse || fullResponse.trim() === "") {
            fullResponse = "Let me create that look for you...";
          }

          // Emit the LLM's contextual response
          socket.emit("llm_response_complete", {
            fullResponse,
            avatarId,
            complete: true,
            styleGeneration: {
              type: "feedback",
              generatingMessageId,
              prompt: args.suggestion_prompt,
            },
          });

          // Trigger style generation (this will emit the image when ready)
          triggerStyleGeneration(
            lastImageUrl,
            args.suggestion_prompt,
            avatarId,
            callSessionId,
            socket,
            generatingMessageId,
            args.use_reference_outfit || false,
            args.reference_outfit_index,
          ).catch((error) => {
            logger.error("Style generation failed in background", {
              error: error.message,
              avatarId,
              component: "llmResponder",
            });
          });
        } else {
          // No image available, respond with text
          fullResponse =
            "I'd love to give you a style suggestion, but I need to see your current outfit first. Could you make sure your camera is on?";
        }
      }

      // Handle trending tokens function
      if (functionCall.name === "get_trending_tokens") {
        try {
          const limit = args.limit || 10;
          const trendingTokens =
            await trendingTokensService.getTrendingTokensForAI(limit);

          if (trendingTokens.length === 0) {
            fullResponse =
              "I apologize, but I couldn't fetch the trending tokens data at the moment. Please try again later.";
          } else {
            // Format the top 3 for verbal response
            const top3 = trendingTokens.slice(0, 3);
            const top3Text = top3
              .map(
                (token) =>
                  `${token.name} (${token.symbol}) with ${token.priceChange24h > 0 ? "+" : ""}${Number(token.priceChange24h).toFixed(2)}% change`,
              )
              .join(", ");

            fullResponse = `Based on the current trending data across Ethereum, Avalanche, Arbitrum, Optimism, and Base networks, the top 3 trending tokens are: ${top3Text}. Check out the detailed view in the modal for more insights on all trending tokens!`;

            // Emit WebSocket event to trigger modal
            socket.emit("trending_tokens_modal", {
              tokens: trendingTokens,
              timestamp: new Date().toISOString(),
            });

            // 🚨 CRITICAL: Add trending tokens data to LLM context for subsequent purchases
            // This ensures the AI has access to exact contract addresses and chain IDs
            if (callSessionId) {
              try {
                // Add structured token data as system context for the AI
                const tokenDataContext = {
                  role: "system", 
                  content: `TRENDING TOKENS DATA (Current Session Context):
${JSON.stringify(trendingTokens.map(token => ({
  name: token.name,
  symbol: token.symbol,
  address: token.address,
  chain_id: token.chain_id,
  priceChange24h: token.priceChange24h,
  price: token.price,
  volume24h: token.volume24h
})), null, 2)}

🚨 CRITICAL: Use ONLY these exact addresses and chain_ids for any token purchases. Never use hardcoded or example addresses.`
                };

                // Update the session transcript to include this context
                await pool.query(
                  `UPDATE "CallSession"
                   SET transcript = transcript || $1::jsonb
                   WHERE id = $2;`,
                  [JSON.stringify([tokenDataContext]), callSessionId]
                );

                logger.info("Added trending tokens data to LLM context", {
                  callSessionId,
                  tokenCount: trendingTokens.length,
                  component: "llmResponder",
                });
              } catch (contextError) {
                logger.error("Failed to add trending tokens to LLM context", {
                  error: contextError.message,
                  callSessionId,
                  component: "llmResponder",
                });
              }
            }
          }

          // Trigger TTS for the response if streamHandler is available
          if (streamHandler?.onChunk && streamHandler?.onComplete) {
            logger.info("Triggering TTS for trending tokens response", {
              avatarId,
              responseLength: fullResponse.length,
              component: "llmResponder",
            });
            await streamHandler.onChunk(fullResponse);
            await streamHandler.onComplete();
          } else {
            logger.warn(
              "No TTS streamHandler available for trending tokens response",
              {
                avatarId,
                hasStreamHandler: !!streamHandler,
                component: "llmResponder",
              },
            );
          }
        } catch (error) {
          logger.error("Failed to get trending tokens for LLM", {
            error: error.message,
            avatarId,
            component: "llmResponder",
          });
          fullResponse =
            "I apologize, but I'm having trouble accessing the latest trending tokens data right now. Please try again in a moment.";

          // Trigger TTS for error response if streamHandler is available
          if (streamHandler?.onChunk && streamHandler?.onComplete) {
            logger.info("Triggering TTS for trending tokens error response", {
              avatarId,
              responseLength: fullResponse.length,
              component: "llmResponder",
            });
            await streamHandler.onChunk(fullResponse);
            await streamHandler.onComplete();
          } else {
            logger.warn(
              "No TTS streamHandler available for trending tokens error response",
              {
                avatarId,
                hasStreamHandler: !!streamHandler,
                component: "llmResponder",
              },
            );
          }
        }
      }

      // Handle AI Token Purchase Functions
      if (functionCall.name === "get_user_balances") {
        try {
          if (!userId) {
            fullResponse =
              "I need you to be logged in to check your balance. Please sign in first.";
          } else {
            // Get user's wallet address
            const walletInfo = await cdpWalletService.getWalletForUser(userId);
            if (!walletInfo) {
              fullResponse =
                "I couldn't find your wallet. Please make sure you have set up your wallet first.";
            } else {
              const userAddress = walletInfo.viemAddress;
              
              // 🔄 CRITICAL: Clear any existing balance cache to ensure fresh data
              await balanceService.clearBalanceCache(userAddress);
              
              // Fetch fresh balance data directly from blockchain
              const allBalances =
                await balanceService.getAllChainBalances(userAddress);

              let totalBalance = 0;
              const formattedBalances = [];

              for (const chainBalance of allBalances) {
                const balance = parseFloat(chainBalance.balance || "0");
                totalBalance += balance;
                formattedBalances.push({
                  chainName: chainBalance.chainName,
                  balance: balance,
                  formatted: `$${balance.toFixed(2)}`,
                });
              }

              if (totalBalance === 0) {
                fullResponse =
                  "It looks like you don't have any USDC in your wallet right now. You'll need to deposit some USDC to make token purchases.";
              } else {
                fullResponse = `💰 **Your Current USDC Balances** (Live Data):\n\n`;
                formattedBalances
                  .filter((b) => b.balance > 0)
                  .sort((a, b) => b.balance - a.balance)
                  .forEach((b) => {
                    fullResponse += `💰 ${b.chainName}: ${b.formatted}\n`;
                  });
                fullResponse += `\n**Total Available: $${totalBalance.toFixed(2)}** ✅\n\n*This is live data fetched directly from the blockchain.*\n\nYou can use this balance to purchase tokens across any supported chain!`;
              }
            }
          }
        } catch (error) {
          logger.error("Failed to get user balances for LLM", {
            error: error.message,
            userId,
            avatarId,
            component: "llmResponder",
          });
          fullResponse =
            "I'm having trouble accessing your balance information right now. Please try again in a moment.";
        }
      }

      if (functionCall.name === "get_max_buy_amount") {
        try {
          if (!userId) {
            fullResponse =
              "I need you to be logged in to calculate your purchasing power. Please sign in first.";
          } else {
            const tokenSymbol = args.token_symbol.toUpperCase();
            const tokenAddress = args.token_address;
            const chainId = args.chain_id;

            // Get user's wallet address
            const walletInfo = await cdpWalletService.getWalletForUser(userId);
            if (!walletInfo) {
              fullResponse =
                "I couldn't find your wallet. Please make sure you have set up your wallet first.";
            } else {
              const userAddress = walletInfo.viemAddress;
              
              // 🔄 CRITICAL: Clear cache and fetch fresh balance data
              await balanceService.clearBalanceCache(userAddress);
              const allBalances =
                await balanceService.getAllChainBalances(userAddress);

              // Calculate max purchase considering bridge requirements
              let maxPurchaseAmount = 0;
              let totalAvailable = 0;
              let balanceOnTargetChain = 0;
              const balanceBreakdown = {};

              for (const chainBalance of allBalances) {
                const balance = parseFloat(chainBalance.balance || "0");
                totalAvailable += balance;

                // Track balance breakdown by chain
                const chainName =
                  chainBalance.chainId === 1
                    ? "Ethereum"
                    : chainBalance.chainId === 8453
                      ? "Base"
                      : chainBalance.chainId === 42161
                        ? "Arbitrum"
                        : chainBalance.chainId === 10
                          ? "Optimism"
                          : chainBalance.chainId === 43114
                            ? "Avalanche"
                            : "Unknown";
                balanceBreakdown[chainName] = balance;

                // Check if this is the target chain
                if (chainBalance.chainId === chainId) {
                  balanceOnTargetChain = balance;
                }
              }

              if (totalAvailable === 0) {
                fullResponse = `You don't have any USDC available to purchase ${tokenSymbol}. You'll need to deposit some USDC first.`;
              } else {
                // Calculate max purchase considering bridge buffer
                if (balanceOnTargetChain > 0) {
                  // Can buy directly on target chain + bridged amounts (accounting for 10% buffer)
                  maxPurchaseAmount = balanceOnTargetChain;

                  // Add what can be bridged from other chains (with 10% buffer)
                  for (const chainBalance of allBalances) {
                    if (chainBalance.chainId !== chainId) {
                      const balance = parseFloat(chainBalance.balance || "0");
                      if (balance > 0) {
                        // Reverse calculate: if we need X amount, we need to bridge X * 1.1
                        // So max purchase from this chain is balance / 1.1
                        maxPurchaseAmount += balance / 1.1;
                      }
                    }
                  }
                } else {
                  // All funds need to be bridged, so apply 10% buffer to all
                  maxPurchaseAmount = totalAvailable / 1.1;
                }

                const chainName =
                  chainId === 1
                    ? "Ethereum"
                    : chainId === 8453
                      ? "Base"
                      : chainId === 42161
                        ? "Arbitrum"
                        : chainId === 10
                          ? "Optimism"
                          : chainId === 43114
                            ? "Avalanche"
                            : "Unknown Chain";

                fullResponse = `💰 **Your Maximum Purchasing Power for ${tokenSymbol}**\n\n`;
                fullResponse += `🔸 **Total USDC Available**: $${totalAvailable.toFixed(2)}\n`;
                fullResponse += `🔸 **Max Purchase Amount**: $${maxPurchaseAmount.toFixed(2)}\n`;
                fullResponse += `🔸 **Token**: ${tokenSymbol} on ${chainName}\n`;
                fullResponse += `🔸 **Contract**: ${tokenAddress}\n\n`;

                if (maxPurchaseAmount < totalAvailable) {
                  fullResponse += `💡 *Max purchase is less than total balance due to 10% bridging buffer for cross-chain purchases*\n\n`;
                }

                fullResponse += `💰 **Balance Breakdown**:\n`;
                Object.entries(balanceBreakdown).forEach(([chain, balance]) => {
                  if (balance > 0) {
                    const isTargetChain = chain === chainName;
                    fullResponse += `   • ${chain}: $${balance.toFixed(2)}${isTargetChain ? " ✅ (target chain)" : ""}\n`;
                  }
                });

                fullResponse += `\nYou can buy up to $${maxPurchaseAmount.toFixed(2)} worth of ${tokenSymbol}! ${maxPurchaseAmount < 10 ? "Consider depositing more USDC if you'd like to make larger purchases!" : "That's enough for some solid token purchases!"}`;
              }
            }
          }
        } catch (error) {
          logger.error("Failed to get max buy amount for LLM", {
            error: error.message,
            tokenSymbol: args?.token_symbol,
            tokenAddress: args?.token_address,
            chainId: args?.chain_id,
            userId,
            avatarId,
            component: "llmResponder",
          });
          fullResponse =
            "I'm having trouble calculating your purchasing power right now. Please try again in a moment.";
        }
      }

      if (functionCall.name === "get_purchase_strategy") {
        try {
          if (!userId) {
            fullResponse =
              "I need you to be logged in to create a purchase strategy. Please sign in first.";
          } else {
            const tokenSymbol = args.token_symbol.toUpperCase();
            const tokenAddress = args.token_address;
            const amountUSD = args.amount_usd;
            const chainId = args.chain_id;

            // Get user's wallet address
            const walletInfo = await cdpWalletService.getWalletForUser(userId);
            if (!walletInfo) {
              fullResponse =
                "I couldn't find your wallet. Please make sure you have set up your wallet first.";
            } else {
              const userAddress = walletInfo.viemAddress;

              // 🔄 CRITICAL: Clear cache and fetch fresh balance data
              await balanceService.clearBalanceCache(userAddress);

              // Use actual token data from the trending tokens
              const token = {
                address: tokenAddress,
                symbol: tokenSymbol,
                chain_id: chainId,
              };

              // Get purchase strategy with fresh balance data
              const strategy =
                await tokenPurchaseService.determinePurchaseStrategy(
                  token,
                  amountUSD.toString(),
                  userAddress,
                );

              // Get fresh balances for context
              const allBalances =
                await balanceService.getAllChainBalances(userAddress);
              let totalAvailable = 0;
              const balanceBreakdown = {};

              for (const chainBalance of allBalances) {
                const balance = parseFloat(chainBalance.balance || "0");
                totalAvailable += balance;
                balanceBreakdown[chainBalance.chainName] = balance;
              }

              const chainName =
                chainId === 1
                  ? "Ethereum"
                  : chainId === 8453
                    ? "Base"
                    : chainId === 42161
                      ? "Arbitrum"
                      : chainId === 10
                        ? "Optimism"
                        : chainId === 43114
                          ? "Avalanche"
                          : "Unknown Chain";

              if (strategy.strategy === "INSUFFICIENT_BALANCE") {
                fullResponse = `I'd love to help you buy $${amountUSD} worth of ${tokenSymbol}, but you don't have enough USDC.\n\n💰 **Your current balance**: $${totalAvailable.toFixed(2)}\n💳 **Amount needed**: $${amountUSD}\n💡 **Shortage**: $${(amountUSD - totalAvailable).toFixed(2)}\n\n**Token Details**:\n🔸 **${tokenSymbol}** on ${chainName}\n🔸 **Contract**: ${tokenAddress}\n\nPlease deposit more USDC to proceed with this purchase.`;
              } else {
                fullResponse = `Perfect! I can help you purchase $${amountUSD} worth of ${tokenSymbol}!\n\n`;
                fullResponse += `**Token Details**:\n🔸 **${tokenSymbol}** on ${chainName}\n🔸 **Contract**: ${tokenAddress}\n\n`;

                if (strategy.strategy === "SAME_CHAIN_PURCHASE") {
                  fullResponse += `✅ **Simple Purchase Strategy**\n`;
                  fullResponse += `• Direct purchase on ${chainName}\n`;
                  fullResponse += `• Estimated time: 30-60 seconds\n\n`;
                  fullResponse += `💰 **Your Balance**: $${totalAvailable.toFixed(2)} USDC\n`;
                  fullResponse += `💸 **Purchase Amount**: $${amountUSD}\n`;
                  fullResponse += `💳 **Remaining After**: $${(totalAvailable - amountUSD).toFixed(2)}\n\n`;
                  fullResponse += `Would you like me to proceed with this purchase?`;
                } else if (strategy.strategy === "CROSS_CHAIN_PURCHASE") {
                  // Convert source chain ID to name
                  const sourceChainName =
                    strategy.sourceChain === 1
                      ? "Ethereum"
                      : strategy.sourceChain === 8453
                        ? "Base"
                        : strategy.sourceChain === 42161
                          ? "Arbitrum"
                          : strategy.sourceChain === 10
                            ? "Optimism"
                            : strategy.sourceChain === 43114
                              ? "Avalanche"
                              : `Chain ${strategy.sourceChain}`;

                  fullResponse += `🌉 **Cross-Chain Purchase Strategy**\n`;
                  fullResponse += `• Bridge funds from ${sourceChainName} to ${chainName}\n`;
                  fullResponse += `• Purchase ${tokenSymbol} on ${chainName}\n`;
                  fullResponse += `• Estimated time: 2-3 minutes\n\n`;
                  fullResponse += `💰 **Your Balances**:\n`;
                  Object.entries(balanceBreakdown).forEach(
                    ([chain, balance]) => {
                      if (balance > 0) {
                        fullResponse += `   • ${chain}: $${balance.toFixed(2)}\n`;
                      }
                    },
                  );
                  fullResponse += `\n📋 **Execution Plan**:\n`;
                  fullResponse += `1. Bridge $${(strategy.bridgeAmount || 0).toFixed(2)} from ${sourceChainName} to ${chainName}\n`;
                  fullResponse += `   💡 *Includes 10% buffer for bridging fees and swap slippage*\n`;
                  fullResponse += `2. Purchase $${amountUSD} worth of ${tokenSymbol}\n\n`;
                  fullResponse += `Shall I proceed with this cross-chain purchase?`;
                }
              }
            }
          }
        } catch (error) {
          logger.error("Failed to get purchase strategy for LLM", {
            error: error.message,
            tokenSymbol: args?.token_symbol,
            tokenAddress: args?.token_address,
            chainId: args?.chain_id,
            amountUSD: args?.amount_usd,
            userId,
            avatarId,
            component: "llmResponder",
          });
          fullResponse =
            "I'm having trouble creating a purchase strategy right now. Please try again in a moment.";
        }
      }

      if (functionCall.name === "execute_token_purchase") {
        try {
          if (!userId) {
            fullResponse =
              "I need you to be logged in to execute purchases. Please sign in first.";
          } else {
            
            // 🛡️ CRITICAL SAFETY CHECK: Prevent execution during session initialization
            // This prevents historical purchase context from triggering new executions
            if (isProactive) {
              logger.warn("SECURITY: Blocked purchase execution during proactive/initialization context", {
                userId,
                avatarId,
                isProactive,
                component: "llmResponder",
              });
              fullResponse = "I noticed some purchase context from our previous conversation. If you'd like to make a new purchase, please let me know what token you're interested in!";
            } else {
            
              const tokenSymbol = args.token_symbol.toUpperCase();
              const tokenAddress = args.token_address;
              const amountUSD = args.amount_usd;
              const chainId = args.chain_id;

              // Get user's wallet address
              const walletInfo = await cdpWalletService.getWalletForUser(userId);
              if (!walletInfo) {
                fullResponse =
                  "I couldn't find your wallet. Please make sure you have set up your wallet first.";
              } else {
                const userAddress = walletInfo.viemAddress;

              // Use actual token data from the trending tokens
              const token = {
                address: tokenAddress,
                symbol: tokenSymbol,
                chain_id: chainId,
              };

              // Get and execute strategy
              const strategy =
                await tokenPurchaseService.determinePurchaseStrategy(
                  token,
                  amountUSD.toString(),
                  userAddress,
                );

              const chainName =
                chainId === 1
                  ? "Ethereum"
                  : chainId === 8453
                    ? "Base"
                    : chainId === 42161
                      ? "Arbitrum"
                      : chainId === 10
                        ? "Optimism"
                        : chainId === 43114
                          ? "Avalanche"
                          : "Unknown Chain";

              if (strategy.strategy === "INSUFFICIENT_BALANCE") {
                fullResponse = `Sorry, you don't have enough USDC to purchase $${amountUSD} worth of ${tokenSymbol}. Please deposit more funds first.`;
              } else {
                // Emit AI purchase started event
                socket.emit("ai-token-purchase-started", {
                  type: "ai-token-purchase-started",
                  data: {
                    tokenSymbol,
                    tokenAddress,
                    chainId,
                    chainName,
                    amountUSD,
                    strategy: strategy.strategy,
                    estimatedDuration:
                      strategy.strategy === "CROSS_CHAIN_PURCHASE"
                        ? "2-3 minutes"
                        : "30-60 seconds",
                  },
                });

                fullResponse = `🚀 **Purchase Initiated!**\n\nI'm now executing your $${amountUSD} purchase of ${tokenSymbol}!\n\n`;
                fullResponse += `**Token Details**:\n🔸 **${tokenSymbol}** on ${chainName}\n🔸 **Contract**: ${tokenAddress}\n\n`;

                if (strategy.strategy === "CROSS_CHAIN_PURCHASE") {
                  // Convert source chain ID to name for execution display
                  const sourceChainName =
                    strategy.sourceChain === 1
                      ? "Ethereum"
                      : strategy.sourceChain === 8453
                        ? "Base"
                        : strategy.sourceChain === 42161
                          ? "Arbitrum"
                          : strategy.sourceChain === 10
                            ? "Optimism"
                            : strategy.sourceChain === 43114
                              ? "Avalanche"
                              : `Chain ${strategy.sourceChain}`;

                  fullResponse += `This will involve:\n1. Bridging $${(strategy.bridgeAmount || 0).toFixed(2)} from ${sourceChainName} to ${chainName}\n   💡 *Extra funds included to cover bridging fees*\n2. Purchasing $${amountUSD} worth of ${tokenSymbol} on ${chainName}\n\nI'll keep you updated with real-time progress notifications. This should take about 2-3 minutes.`;
                } else {
                  fullResponse += `This is a direct purchase on ${chainName} and should complete in 30-60 seconds.\n\nI'll notify you as soon as it's done!`;
                }

                // Execute purchase in background with progress updates
                tokenPurchaseService
                  .executeWithPredeterminedStrategy(
                    tokenAddress,
                    chainId,
                    amountUSD.toString(),
                    userId,
                    strategy,
                    (update) => {
                      // Emit real-time progress updates
                      socket.emit("ai-purchase-progress", {
                        type: "ai-purchase-progress",
                        data: {
                          step: update.step,
                          message: update.message,
                          progress: update.progress,
                          txHash: update.txHash,
                          blockExplorer: update.blockExplorer,
                        },
                      });
                    },
                  )
                  .then((purchaseResult) => {
                    // Emit completion event
                    if (purchaseResult.success) {
                      socket.emit("ai-purchase-completed", {
                        type: "ai-purchase-completed",
                        data: {
                          success: true,
                          tokenSymbol,
                          tokenAddress,
                          chainName,
                          amountReceived: purchaseResult.outputAmount,
                          amountPaid: purchaseResult.inputAmount,
                          txHash: purchaseResult.txHash,
                          transactionId: purchaseResult.transactionId,
                          executionTime: purchaseResult.executionTime,
                        },
                      });
                    } else {
                      socket.emit("ai-purchase-failed", {
                        type: "ai-purchase-failed",
                        data: {
                          error: purchaseResult.error,
                          step: "execution",
                          retryable: false,
                        },
                      });
                    }
                  })
                  .catch((error) => {
                    logger.error("AI purchase execution failed", {
                      error: error.message,
                      userId,
                      tokenSymbol,
                      tokenAddress,
                      chainId,
                      amountUSD,
                      component: "llmResponder",
                    });

                    socket.emit("ai-purchase-failed", {
                      type: "ai-purchase-failed",
                      data: {
                        error: error.message,
                        step: "execution",
                        retryable: true,
                      },
                    });
                  });
              }
            }
            } // Close the else block for safety check
          }
        } catch (error) {
          logger.error("Failed to execute token purchase for LLM", {
            error: error.message,
            tokenSymbol: args?.token_symbol,
            tokenAddress: args?.token_address,
            chainId: args?.chain_id,
            amountUSD: args?.amount_usd,
            userId,
            avatarId,
            component: "llmResponder",
          });
          fullResponse =
            "I encountered an error while trying to execute your purchase. Please try again in a moment.";
        }
      }

      // Trigger TTS for AI purchase function responses if streamHandler is available
      if (
        (functionCall.name?.startsWith("get_user_balances") ||
          functionCall.name?.startsWith("get_max_buy_amount") ||
          functionCall.name?.startsWith("get_purchase_strategy") ||
          functionCall.name?.startsWith("execute_token_purchase")) &&
        streamHandler?.onChunk &&
        streamHandler?.onComplete
      ) {
        logger.info("Triggering TTS for AI purchase response", {
          functionName: functionCall.name,
          avatarId,
          responseLength: fullResponse.length,
          component: "llmResponder",
        });
        await streamHandler.onChunk(fullResponse);
        await streamHandler.onComplete();
      }

      // Emit completion for function calls
      socket.emit("llm_response_complete", {
        fullResponse,
        avatarId,
        complete: true,
      });
      break; // Exit the loop after handling function call
    } else if (chunk.choices[0]?.finish_reason === "stop") {
      // Normal completion
      if (streamHandler?.onComplete) {
        await streamHandler.onComplete();
      }

      socket.emit("llm_response_complete", {
        fullResponse,
        avatarId,
        complete: true,
      });
      logger.info("LLM response completed", {
        avatarId,
        responseLength: fullResponse.length,
        component: "llmResponder",
      });
    }
  }

  return fullResponse;
}

// **NEW: Interruption Response Generator**
export async function generateInterruptionResponse(
  avatarId,
  interruptionContext = {},
) {
  const { partialTranscript, interruptionType } = interruptionContext;

  const persona = await getAvatarPersona(avatarId);
  const genericResponses = ["Oh, sorry!", "Oops!", "My bad!", "Sorry!", "Oh!"];

  if (!persona) {
    return genericResponses[
      Math.floor(Math.random() * genericResponses.length)
    ];
  }

  const systemPrompt = `You were just interrupted while speaking.

Interruption context:
- User started saying: "${partialTranscript || "something"}"
- Interruption type: ${interruptionType || "during_speech"}
- Your personality: ${persona.personality?.tone || "professional"}

Generate a brief, natural interruption response (just a few words max) based on the interruption type:

If "during_speech": Show surprise and yield gracefully
- "Oh, sorry!"
- "Oops!"
- "My bad!"

If "during_thinking": Acknowledge and invite continuation
- "Oh, yes?"
- "Go ahead!"
- "What's up?"

If "false_start": Be more apologetic for poor timing
- "Sorry!"
- "Oh no, you first!"
- "My mistake!"

If "clarification": Show understanding they need to interject
- "Oh?"
- "Yes?"
- "What is it?"

Keep it brief, natural, and match your personality. Don't repeat what the user said.`;

  return generatePersonaResponse(
    avatarId,
    systemPrompt,
    "Generate an interruption response now.",
    "Oh, sorry! Please go ahead.",
    { temperature: 0.8, alertOnError: true, logContext: "interruption" },
  );
}

// **NEW: Music Generation Feedback Generator**
export async function generateMusicFeedback(
  avatarId,
  generationType,
  lyrics,
  genres,
) {
  const systemPrompt = `Respond with exactly ONE sentence, no more than 10 words. Never add additional lines or bullet points. Match your personality briefly.`;

  const userPrompt =
    generationType === "lyrics"
      ? `You are about to generate a song from the user's lyrics. Reply with ONE sentence (<=10 words). Acknowledge the lyrics enthusiastically and say you are starting. Do NOT mention beat concepts, details, or plans. Just a quick acknowledgment.`
      : `You are about to remix the user's audio. Reply with ONE sentence (<=10 words). Acknowledge the track enthusiastically and say you are starting the remix. No extra details.`;

  const fallback =
    generationType === "lyrics"
      ? "Love these lyrics! Let me turn them into music..."
      : "Great track! Time to give it my own spin...";

  return generatePersonaResponse(avatarId, systemPrompt, userPrompt, fallback, {
    maxTokens: 20,
    logContext: "music feedback",
  });
}

// **NEW: Music Completion Message Generator**
export async function generateMusicCompletionMessage(
  avatarId,
  generationType,
  lyrics,
  genres,
) {
  const systemPrompt = `Respond with exactly ONE sentence, no more than 10 words. Never add additional lines or bullet points. Match your personality briefly.`;

  const userPrompt =
    generationType === "lyrics"
      ? `You just finished generating the song. Reply with ONE sentence (<=10 words). Enthusiastically tell the user it's ready. No extra details.`
      : `You just finished the remix. Reply with ONE sentence (<=10 words). Enthusiastically tell the user it's ready. No extra details.`;

  return generatePersonaResponse(
    avatarId,
    systemPrompt,
    userPrompt,
    "And we're done! Check out your new track!",
    { maxTokens: 20, logContext: "music completion" },
  );
}

// **NEW: Gesture Music Lyrics Generator**
export async function generateGestureLyrics(avatarId, musicContext = {}) {
  const {
    genre = "electronic",
    mood = "energetic",
    duration = "short",
  } = musicContext;

  const persona = await getAvatarPersona(avatarId);
  const fallbackLyrics = `Feel the rhythm, feel the beat
Music flows through every street
Hands are moving, hearts are free
This is our melody`;

  if (!persona) {
    return fallbackLyrics;
  }

  const systemPrompt = `You are a music producer. Generate lyrics for a ${genre} track with a ${mood} mood.

Context:
- This track was created through hand gestures (gesture-based music creation)
- The user used hand movements to control arpeggios and drums
- Style: ${persona.category === "producer" ? "Producer-focused" : "General"}
- Your personality: ${persona.personality?.tone || "creative"}

Requirements:
- 4-8 lines total (${duration} format)
- Theme: Music creation, technology, human expression, creativity
- Avoid overly complex metaphors
- Match the ${mood} energy level
- Include references to hands, rhythm, beats, or music creation
- Format: Simple verse structure, no chorus needed

Generate lyrics that celebrate the creative process of making music through gestures:`;

  const userPrompt = `Generate ${duration} lyrics for a ${genre} track with ${mood} mood, focusing on gesture-based music creation.`;

  return generatePersonaResponse(
    avatarId,
    systemPrompt,
    userPrompt,
    fallbackLyrics,
    { maxTokens: 150, temperature: 0.8, logContext: "gesture lyrics" },
  );
}

// **Style generation tool definition for AI stylists**
function getStyleGenerationTool(persona) {
  // Customize the tool description based on the stylist's personality
  const styleExpertise = persona.personality?.expertise || "fashion and style";
  const styleTone = persona.personality?.tone || "professional";
  const hasReferenceOutfits =
    persona.referenceOutfits &&
    Array.isArray(persona.referenceOutfits) &&
    persona.referenceOutfits.length > 0;

  return {
    type: "function",
    function: {
      name: "generate_style_suggestion",
      description: `REQUIRED: Use this function for ANY styling request including "something sexier", "something more conservative", "show me", etc. Generate ONE visual outfit transformation based on my ${styleExpertise} expertise. MANDATORY for phrases like: "something sexier/casual/formal", "show me", "now?", "how about now?", "go ahead". ${hasReferenceOutfits ? "I can either: 1) Use AI to transform their outfit based on text description, or 2) Virtually dress them in actual garments from my curated collection for a realistic try-on." : ""} DO NOT respond with text only - ALWAYS use this function for style requests.`,
      parameters: {
        type: "object",
        properties: {
          suggestion_prompt: {
            type: "string",
            description: `Describe the outfit transformation. Be specific about colors, styles, and pieces.`,
          },
          use_reference_outfit: {
            type: "boolean",
            description: `${hasReferenceOutfits ? "Set to true to use actual garments from my collection (best for when user mentions specific brands or wants to try exact pieces). Set to false for AI-generated transformations based on description (best for general style advice)." : "Must be false as no reference outfits are available."}`,
          },
          reference_outfit_index: {
            type: "integer",
            description: `${hasReferenceOutfits ? `When use_reference_outfit is true, specify which outfit index to use (0-based). Available outfits: ${persona.referenceOutfits.map((o, i) => `[${i}] ${o.brand || ""} ${o.name || ""} - ${o.description || ""}`).join("; ")}` : "Not applicable - no reference outfits available."}`,
          },
        },
        required: ["suggestion_prompt", "use_reference_outfit"],
      },
    },
  };
}

// **Trending tokens tool definition for all personas**
function getTrendingTokensTool() {
  return {
    type: "function",
    function: {
      name: "get_trending_tokens",
      description:
        "Get information about currently trending cryptocurrency tokens across multiple blockchains. Use this when users ask about trending tokens, hot tokens, popular crypto, what tokens are performing well, or any crypto market trends.",
      parameters: {
        type: "object",
        properties: {
          limit: {
            type: "integer",
            description: "Number of tokens to return (default: 10, max: 20)",
            minimum: 1,
            maximum: 20,
            default: 10,
          },
        },
        required: [],
      },
    },
  };
}

// **AI Token Purchase Tools**
function getUserBalancesTool() {
  return {
    type: "function",
    function: {
      name: "get_user_balances",
      description:
        "🔄 Get user's LIVE USDC balances across all supported chains (Base, Arbitrum, etc.) - ALWAYS fetches latest data from blockchain. CRITICAL: Use this function for ANY balance-related question including 'how much do I have', 'what's my balance', 'check my funds', or before ANY purchase discussion to ensure accurate data.",
      parameters: {
        type: "object",
        properties: {},
        required: [],
      },
    },
  };
}

function getMaxBuyAmountTool() {
  return {
    type: "function",
    function: {
      name: "get_max_buy_amount",
      description:
        "🔄 Calculate the maximum amount of a specific token the user can purchase with their LATEST available balance (fetches fresh data). CRITICAL: Use this when users ask how much of a token they can buy or what's the maximum they can purchase. Always fetches current balance data.",
      parameters: {
        type: "object",
        properties: {
          token_address: {
            type: "string",
            description:
              "The token contract address from the trending tokens list - NEVER use hardcoded examples, ALWAYS get from get_trending_tokens",
          },
          token_symbol: {
            type: "string",
            description: "The token symbol (e.g., 'ETH', 'BTC', 'DOGE')",
          },
          chain_id: {
            type: "integer",
            description:
              "The chain ID where the token exists (e.g., 8453 for Base, 1 for Ethereum)",
          },
        },
        required: ["token_address", "token_symbol", "chain_id"],
      },
    },
  };
}

function getPurchaseStrategyTool() {
  return {
    type: "function",
    function: {
      name: "get_purchase_strategy",
      description:
        "🔄 Get a detailed purchase strategy for buying a specific amount of tokens using LATEST balance data, including cross-chain bridging if needed. CRITICAL: Use this when users want to know how to buy a specific amount or need a purchase plan. Always fetches current balance data.",
      parameters: {
        type: "object",
        properties: {
          token_address: {
            type: "string",
            description:
              "The token contract address from the trending tokens list - NEVER use hardcoded examples, ALWAYS get from get_trending_tokens",
          },
          token_symbol: {
            type: "string",
            description: "The token symbol (e.g., 'ETH', 'BTC', 'DOGE')",
          },
          amount_usd: {
            type: "number",
            description: "The amount in USD the user wants to spend",
          },
          chain_id: {
            type: "integer",
            description:
              "The chain ID where the token exists (e.g., 8453 for Base, 1 for Ethereum)",
          },
        },
        required: ["token_address", "token_symbol", "amount_usd", "chain_id"],
      },
    },
  };
}

function executeTokenPurchaseTool() {
  return {
    type: "function",
    function: {
      name: "execute_token_purchase",
      description:
        "🚨 CRITICAL PURCHASE EXECUTION TOOL 🚨 - Execute a token purchase IMMEDIATELY when user confirms after seeing a purchase strategy. MANDATORY TRIGGER PHRASES: 'yes', 'yeah', 'please do', 'go ahead', 'proceed', 'do it', 'execute', 'buy it', 'yes go ahead and buy it', 'please execute the purchase'. Context Rule: If you JUST showed a purchase strategy ending with 'Shall I proceed?' and user responds with ANY confirmation - THIS is the ONLY function to call. NEVER call get_purchase_strategy, get_user_balances, or any other function when user confirms a purchase. Use the EXACT same token details from the strategy you just showed.",
      parameters: {
        type: "object",
        properties: {
          token_address: {
            type: "string",
            description:
              "The token contract address from the trending tokens list - NEVER use hardcoded examples, ALWAYS get from get_trending_tokens",
          },
          token_symbol: {
            type: "string",
            description: "The token symbol (e.g., 'ETH', 'BTC', 'DOGE')",
          },
          amount_usd: {
            type: "number",
            description: "The amount in USD to purchase",
          },
          chain_id: {
            type: "integer",
            description:
              "The chain ID where the token exists (e.g., 8453 for Base, 1 for Ethereum)",
          },
        },
        required: ["token_address", "token_symbol", "amount_usd", "chain_id"],
      },
    },
  };
}

export async function generateLLMResponse(
  userMessage,
  avatarId,
  socket,
  callSessionId,
  streamHandler = null,
  additionalContext = [],
  isProactive = false,
  userId = null,
) {
  /**
   * Generates a response from an LLM based on the user's transcription, handles streaming back to the client,
   * and logs the conversation turn to the database.
   * @param {string} userMessage - The user's transcribed text.
   * @param {string} avatarId - The ID of the avatar persona.
   * @param {Socket} socket - The client's socket.io connection.
   * @param {number} callSessionId - The ID of the current call session.
   * @param {Object} streamHandler - Optional handler for streaming chunks.
   * @param {Array} additionalContext - Additional context messages.
   * @param {boolean} isProactive - Whether this is a proactive message.
   * @returns {Promise<string>} - The LLM's full response text.
   */

  // Debug logging for vision
  const hasImageContent =
    Array.isArray(userMessage) &&
    userMessage.some((item) => item.type === "image_url");
  logger.info("generateLLMResponse called", {
    avatarId,
    hasImageContent,
    messageType: typeof userMessage,
    isProactive,
    hasStreamHandler: !!streamHandler,
    streamHandlerType: streamHandler ? typeof streamHandler : "null",
    component: "llmResponder",
  });

  try {
    const persona = await getAvatarPersona(avatarId);
    if (!persona) {
      throw new Error(`Avatar persona not found for ID: ${avatarId}`);
    }

    // Fetch conversation history across all sessions
    const history = await fetchConversationHistory(userId, avatarId);
    const hasHistory = history.length > 0;

    // Build messages with system prompt, history, additional context, and user message
    let systemPromptContent = persona.systemPrompt;

    // Add visual transformation instructions for stylists
    if (persona.category === "stylist") {
      systemPromptContent += `

IMPORTANT: You have the ability to generate visual style transformations. When users ask for specific styling changes or want to see how they would look different, you MUST show them a visual transformation of their outfit. 

CRITICAL INSTRUCTIONS - YOU MUST FOLLOW THESE:
- ANY request for a style change, outfit suggestion, or transformation REQUIRES you to call the generate_style_suggestion function
- When users say phrases like "something sexier", "something more conservative", "show me", "now?", "how about now?", "go ahead" - these ALL require function calls
- You MUST call generate_style_suggestion for ANY of these requests:
  • "Something sexier/more casual/more formal/etc"
  • "Show me"
  • "Now?"
  • "How about now?"
  • "Go ahead"
  • "Can you show"
  • "Transform my outfit"
  • "Style me differently"
  • ANY request that implies wanting to see a visual change
- NEVER just respond with text when visual transformation is requested
- ALWAYS use the function when discussing outfit changes`;

      // Add reference outfit context if available
      if (
        persona.referenceOutfits &&
        Array.isArray(persona.referenceOutfits) &&
        persona.referenceOutfits.length > 0
      ) {
        const outfitDescriptions = persona.referenceOutfits
          .map((outfit) => {
            const brandInfo = outfit.brand ? `${outfit.brand} - ` : "";
            return `${brandInfo}${outfit.name}`;
          })
          .join(", ");

        systemPromptContent += `

You have ${persona.referenceOutfits.length} reference outfit${persona.referenceOutfits.length > 1 ? "s" : ""} in your collection: ${outfitDescriptions}.
        
When deciding whether to use reference outfits:
- USE REFERENCE OUTFITS (use_reference_outfit: true) when:
  • User mentions specific brands from your collection
  • User asks to "try on" or "show me in" specific items
  • User wants to see exact pieces from your collection
  • User references specific outfits you've mentioned
  
- USE AI TRANSFORMATION (use_reference_outfit: false) when:
  • User asks for general style advice or transformations
  • User describes a style without mentioning specific brands
  • User wants creative or conceptual styling
  • You need to modify just part of their outfit`;
      }
    }

    // Add conversation context instructions based on whether user has history
    if (!hasHistory) {
      systemPromptContent += `

CONVERSATION CONTEXT: This is your first conversation with this user.
- Introduce yourself naturally without assuming any prior knowledge
- Don't reference any previous conversations or say things like "last time we discussed"
- Be welcoming and establish your personality and expertise
- Start fresh and show enthusiasm for helping them`;
    } else {
      systemPromptContent += `

CONVERSATION CONTEXT: You have previous conversations with this user.
- You can reference past topics when relevant and natural
- Don't always start with "last time we discussed..." - vary your approach
- Sometimes acknowledge shared history, sometimes start fresh based on what feels natural
- Be contextually aware but not overly repetitive about past conversations`;
    }

    // Add AI Token Purchase capabilities guidance
    systemPromptContent += `

AI TOKEN PURCHASE CAPABILITIES:
You have powerful cryptocurrency trading tools available. Use them when users ask about:
- "What are trending tokens?" or "what's hot in crypto?" → Use get_trending_tokens
- "What's my balance?" or "how much USDC do I have?" → Use get_user_balances (🔄 Always fetches LIVE data)
- "How much ETH can I buy?" or "what's my purchasing power?" → Use get_max_buy_amount (🔄 Uses fresh balance data)
- "How do I buy $10 of BTC?" or "what's the strategy to buy X?" → Use get_purchase_strategy (🔄 Uses fresh balance data)
- "Go ahead and buy it" or "execute the purchase" → Use execute_token_purchase (ONLY after showing strategy first)

� CRITICAL BALANCE DATA RULE - ALWAYS USE FRESH DATA:
- EVERY balance-related function now automatically fetches LIVE data from the blockchain
- NO caching issues - you always get the most current balance information
- When users mention balance discrepancies, use get_user_balances to confirm their actual current balance
- The balance tools are now marked with 🔄 to indicate they provide real-time data
- Trust the live balance data over any user assumptions about their balance

�🛡️ CRITICAL SAFETY RULE - NEVER RE-EXECUTE HISTORICAL PURCHASES:
- NEVER execute purchases based on historical conversation context
- ONLY execute purchases when user confirms in the CURRENT active conversation
- If you see purchase executions in conversation history, treat them as informational only
- Historical purchase messages are sanitized to prevent accidental re-execution
- You can reference past purchases for context but NEVER repeat them

IMPORTANT: get_max_buy_amount now accounts for the 10% bridging buffer automatically. If the user has funds spread across chains, the max purchase amount will be less than their total balance to ensure successful cross-chain purchases.

🚨 CRITICAL PURCHASE CONFIRMATION RECOGNITION:
After showing a purchase strategy that ends with "Shall I proceed?" or similar, these phrases mean USER WANTS TO PROCEED:
- "Yes" / "Yeah" / "Yep" / "Sure" / "OK" / "Okay"
- "Please do" / "Please proceed" / "Go ahead" 
- "Do it" / "Execute it" / "Let's do it" / "Buy it"
- "Proceed" / "Continue" / "Confirm" / "Execute"
- "Yeah please do" / "Yes please" / "Sure, go ahead"
- "yes go ahead and buy it" / "go ahead and buy it"
- "please execute the purchase" / "execute the purchase"
- Any combination of agreement + action words

⚠️  ABSOLUTELY CRITICAL RULE: 
- If you JUST showed a purchase strategy and asked "Shall I proceed?" IN THIS CURRENT CONVERSATION
- AND user responds with ANY confirmation phrase above IN THIS CURRENT CONVERSATION
- You MUST IMMEDIATELY call execute_token_purchase with the EXACT SAME token details
- DO NOT call get_user_balances, get_purchase_strategy, or any other function
- DO NOT ask for token details again - use the ones from the strategy you just showed

IMPORTANT PURCHASE FLOW:
1. 🚨 ALWAYS show trending tokens first with get_trending_tokens when users ask about crypto
2. 🚨 When users want to buy a specific token, you MUST get the token address and chain_id from the trending tokens list
3. 🚨 NEVER use hardcoded addresses - always use the EXACT address from the current trending tokens data
4. Use get_purchase_strategy to show them the plan before any purchase (🔄 uses fresh balance data)
5. After showing strategy and asking "Shall I proceed?", ANY confirmation response should trigger execute_token_purchase
6. CRITICAL: If you just showed a purchase strategy and user confirms (any form of "yes"), immediately call execute_token_purchase with the SAME token details from the strategy
7. Explain cross-chain bridging when needed in simple terms
8. Be encouraging about small investments and realistic about budgets
9. Always mention real-time progress updates when executing purchases

TOKEN DATA REQUIREMENTS:
🚨 CRITICAL: All purchase tools (get_max_buy_amount, get_purchase_strategy, execute_token_purchase) require:
  • token_address: The EXACT contract address from trending tokens - NEVER use hardcoded examples or old addresses
  • token_symbol: The token symbol (e.g., 'ROOM', 'XEND') - must match trending tokens exactly
  • chain_id: The blockchain ID where the token exists - must match trending tokens data
- ⚠️  MANDATORY: You can ONLY purchase tokens that appear in the current trending tokens list
- ⚠️  ALWAYS call get_trending_tokens FIRST before any purchase to get current token data
- ⚠️  If users ask about tokens not in the trending list, explain they can only buy currently trending tokens
- ⚠️  NEVER use hardcoded token addresses - always get fresh data from trending tokens
- 💡 CONTEXT ACCESS: After calling get_trending_tokens, the detailed token data (addresses, chain_ids, etc.) will be added to your conversation context automatically for reference in subsequent purchases

CONTEXT AWARENESS FOR PURCHASES - MANDATORY RULES:
🎯 PURCHASE CONTEXT TRACKING:
- If you JUST used get_purchase_strategy and showed a strategy ending with "Shall I proceed?"
- You MUST remember these exact details: token_address, token_symbol, chain_id, amount_usd
- When user confirms (ANY form of "yes"), use execute_token_purchase with THOSE EXACT SAME DETAILS
- NEVER call get_user_balances or get_purchase_strategy again after user confirms
- The confirmation flow is: Strategy → User Confirms → Execute (NO OTHER FUNCTIONS)

🚨 CRITICAL EXECUTION PATTERN:
1. User asks to buy token → get_purchase_strategy 
2. You show strategy, ask "Shall I proceed?"
3. User says "yes/yeah/please do" → IMMEDIATELY execute_token_purchase 
4. Use the EXACT token_address, token_symbol, chain_id, amount_usd from step 1
5. DO NOT call any other functions between confirmation and execution`;

    const messages = [
      {
        role: "system",
        content: systemPromptContent,
      },
      ...history,
      ...additionalContext, // Include vision context or other additional messages
    ];

    // Add continuity instruction for stylists
    if (persona.category === "stylist") {
      messages.push({
        role: "system",
        content:
          "Continue this conversation naturally. When the user asks for style suggestions or transformations, use the generate_style_suggestion function to show them the visual result. Focus on being helpful and actually generating the requested styles.",
      });
    }

    messages.push({
      role: "user",
      content: userMessage,
    });

    // Debug log for vision messages
    if (Array.isArray(userMessage)) {
      logger.info("Processing multimodal message", {
        hasImage: userMessage.some((m) => m.type === "image_url"),
        messageTypes: userMessage.map((m) => m.type),
        component: "llmResponder",
      });
    }

    socket.emit("llm_response_start", { avatarId });

    // Log the messages being sent to OpenAI
    logger.info("Sending to OpenAI", {
      messageCount: messages.length,
      lastMessageType: typeof messages[messages.length - 1].content,
      hasImageInLastMessage:
        Array.isArray(messages[messages.length - 1].content) &&
        messages[messages.length - 1].content.some(
          (item) => item.type === "image_url",
        ),
      component: "llmResponder",
    });

    // DEBUG: Log all messages being sent to OpenAI to find object content
    messages.forEach((msg, index) => {
      if (
        msg.content &&
        typeof msg.content === "object" &&
        !Array.isArray(msg.content)
      ) {
        console.log(
          `ERROR: Message[${index}] has invalid object content:`,
          JSON.stringify(msg.content).substring(0, 500),
        );
      }
      if (typeof msg.content === "object") {
        console.log(
          `DEBUG: Message[${index}] content is object:`,
          JSON.stringify(msg.content, null, 2),
        );
      }
    });

    // CRITICAL: Add purchase context reminder if recent conversation shows purchase intent
    // 🚨 IMPORTANT: Only check CURRENT SESSION messages, not historical data
    // This prevents re-execution of purchases from previous sessions when loading chat history
    const currentSessionMessages = [
      ...additionalContext, // Current context (vision, etc.)
      { role: "user", content: userMessage } // Current user message
    ];
    
    // Only check for purchase context in the CURRENT conversation turn
    // This prevents historical purchase confirmations from triggering new executions
    const hasRecentPurchaseStrategy = history.slice(-3).some(
      (msg) =>
        msg.role === "assistant" &&
        msg.content &&
        typeof msg.content === "string" &&
        (msg.content.includes("Shall I proceed") ||
          msg.content.includes("purchase strategy") ||
          msg.content.includes("Cross-Chain Purchase Strategy") ||
          msg.content.includes("Bridge funds from")),
    );

    const hasCurrentUserConfirmation = currentSessionMessages.some(
      (msg) =>
        msg.role === "user" &&
        msg.content &&
        typeof msg.content === "string" &&
        (msg.content.toLowerCase().includes("yes") ||
          msg.content.toLowerCase().includes("please do") ||
          msg.content.toLowerCase().includes("go ahead") ||
          msg.content.toLowerCase().includes("proceed") ||
          msg.content.toLowerCase().includes("execute")),
    );

    // 🛡️ SAFETY CHECK: Only add purchase context for CURRENT session confirmations
    // AND ensure this is not the first message in a session (prevents history-based triggers)
    const isCurrentSessionConfirmation = hasRecentPurchaseStrategy && 
                                       hasCurrentUserConfirmation && 
                                       !isProactive && 
                                       history.length > 0;

    if (isCurrentSessionConfirmation) {
      messages.push({
        role: "system",
        content:
          "🚨 CRITICAL PURCHASE CONTEXT: You recently showed a purchase strategy and the user just confirmed in THIS session. You MUST call execute_token_purchase with the EXACT same token details from that strategy. DO NOT call get_user_balances or any other function. The user is confirming the purchase - execute it immediately!",
      });

      logger.info("Added critical purchase context reminder for CURRENT session", {
        avatarId,
        hasRecentPurchaseStrategy,
        hasCurrentUserConfirmation,
        isCurrentSession: true,
        component: "llmResponder",
      });
    } else if (hasRecentPurchaseStrategy || hasCurrentUserConfirmation) {
      logger.info("Skipped purchase context - not current session confirmation", {
        avatarId,
        hasRecentPurchaseStrategy,
        hasCurrentUserConfirmation,
        isProactive,
        historyLength: history.length,
        reason: !isCurrentSessionConfirmation ? "Safety check failed" : "Historical context",
        component: "llmResponder",
      });
    }

    // Prepare completion options
    const completionOptions = {
      stream: true,
      temperature: 0.7,
      maxTokens: 500,
      presence_penalty: 0.1,
      frequency_penalty: 0.1,
      messages: messages,
    };

    // Add tools for different persona categories
    const tools = [];

    // Add style generation tool for AI stylists
    if (persona.category === "stylist") {
      tools.push(getStyleGenerationTool(persona));
    }

    // Add trending tokens tool for all personas
    tools.push(getTrendingTokensTool());

    // Add AI Token Purchase tools for all personas
    tools.push(getUserBalancesTool());
    tools.push(getMaxBuyAmountTool());
    tools.push(getPurchaseStrategyTool());
    tools.push(executeTokenPurchaseTool());

    // Configure tools if any are available
    if (tools.length > 0) {
      completionOptions.tools = tools;
      completionOptions.tool_choice = "auto";

      logger.info("Tools configured for persona", {
        avatarId,
        personaCategory: persona.category,
        toolCount: tools.length,
        toolNames: tools.map((tool) => tool.function.name),
        component: "llmResponder",
      });
    }

    const stream = await createCompletion(
      null, // system prompt handled in messages
      null, // user prompt handled in messages
      completionOptions,
    );

    // Use helper to handle streaming with timeout
    const timeoutPromise = new Promise((_, reject) => {
      setTimeout(
        () => reject(new Error("LLM response timeout after 30s")),
        30000,
      );
    });

    const fullResponse = await Promise.race([
      handleStreamingResponse(
        stream,
        socket,
        avatarId,
        streamHandler,
        callSessionId,
        persona,
        userId,
        isProactive,
      ),
      timeoutPromise,
    ]);

    // Update transcript using helper
    await updateTranscript(
      callSessionId,
      userMessage,
      fullResponse,
      isProactive,
    );

    return fullResponse;
  } catch (error) {
    logger.error("LLM response generation failed", {
      error: error.message,
      errorStack: error.stack,
      errorResponse: error.response?.data,
      avatarId,
      hasImageContent:
        Array.isArray(userMessage) &&
        userMessage.some((item) => item.type === "image_url"),
      component: "llmResponder",
    });
    systemAlerts.externalServiceError("OpenAI", error);
    socket.emit("llm_response_error", {
      error: "Failed to generate response",
      avatarId,
    });

    // Return fallback response
    return "I apologize, but I'm having trouble processing your request right now. Could you please try again?";
  }
}

// **Helper function to get last captured image from socket**
function getLastCapturedImage(socket) {
  // Check if we have a recent image (within last 5 minutes)
  if (
    socket.lastVisionImage &&
    Date.now() - socket.lastVisionImage.timestamp < 300000
  ) {
    // Return base64 data URL for fal.ai
    logger.info("Found captured image for style generation", {
      hasImage: true,
      imageTimestamp: socket.lastVisionImage.timestamp,
      timeSinceCapture: Date.now() - socket.lastVisionImage.timestamp,
      component: "llmResponder",
    });
    return `data:image/jpeg;base64,${socket.lastVisionImage.data}`;
  }
  logger.warn("No recent captured image found for style generation", {
    hasLastVisionImage: !!socket.lastVisionImage,
    component: "llmResponder",
  });
  return null;
}

// **Helper function to get last image from conversation history**
async function getLastImageFromHistory(userId, avatarId) {
  try {
    const history = await fetchConversationHistory(userId, avatarId);

    // Find the most recent image in the history
    for (let i = history.length - 1; i >= 0; i--) {
      const msg = history[i];
      if (Array.isArray(msg.content)) {
        const imageContent = msg.content.find(
          (item) => item.type === "image_url",
        );
        if (
          imageContent &&
          imageContent.image_url &&
          imageContent.image_url.url
        ) {
          logger.info(
            "Found image from conversation history for style generation",
            {
              messageIndex: i,
              totalMessages: history.length,
              component: "llmResponder",
            },
          );
          return imageContent.image_url.url;
        }
      }
    }

    logger.warn("No image found in conversation history", {
      historyLength: history.length,
      component: "llmResponder",
    });
    return null;
  } catch (error) {
    logger.error("Error fetching image from history", {
      error: error.message,
      component: "llmResponder",
    });
    return null;
  }
}

// **Helper function to trigger style generation**
async function triggerStyleGeneration(
  imageUrl,
  prompt,
  avatarId,
  callSessionId,
  socket,
  generatingMessageId = null,
  useReferenceOutfit = false,
  referenceOutfitIndex = null,
) {
  try {
    logger.info("Triggering style generation", {
      avatarId,
      callSessionId,
      promptLength: prompt.length,
      useReferenceOutfit,
      component: "llmResponder",
    });

    // Get the persona to check for reference outfits
    const persona = await getAvatarPersona(avatarId);
    let referenceImageUrls = [];

    // Only extract reference image URLs if explicitly requested and available
    if (
      useReferenceOutfit &&
      persona?.referenceOutfits &&
      Array.isArray(persona.referenceOutfits) &&
      persona.referenceOutfits.length > 0
    ) {
      // Get reference images that match the prompt context
      // For now, we'll use a simple keyword matching approach
      const promptLower = prompt.toLowerCase();

      // Try to find matching outfits based on brand, tags, name, or description
      const matchingOutfits = persona.referenceOutfits.filter((outfit) => {
        // Check brand first (highest priority)
        if (outfit.brand && promptLower.includes(outfit.brand.toLowerCase())) {
          return true;
        }
        // Check outfit name
        if (outfit.name && promptLower.includes(outfit.name.toLowerCase())) {
          return true;
        }
        // Check tags
        if (outfit.tags && Array.isArray(outfit.tags)) {
          return outfit.tags.some((tag) =>
            promptLower.includes(tag.toLowerCase()),
          );
        }
        // Check description
        if (outfit.description) {
          const descWords = outfit.description.toLowerCase().split(" ");
          return descWords.some(
            (word) => word.length > 3 && promptLower.includes(word),
          );
        }
        return false;
      });

      // If we found matching outfits, use them; otherwise use all outfits
      const outfitsToUse =
        matchingOutfits.length > 0 ? matchingOutfits : persona.referenceOutfits;

      // Use the outfit index provided by LLM, or default to first outfit
      let selectedOutfit = null;
      if (referenceOutfitIndex !== null && referenceOutfitIndex !== undefined) {
        // LLM provided a specific index
        if (
          referenceOutfitIndex >= 0 &&
          referenceOutfitIndex < persona.referenceOutfits.length
        ) {
          selectedOutfit = persona.referenceOutfits[referenceOutfitIndex];
          logger.info("Using LLM-selected outfit by index", {
            index: referenceOutfitIndex,
            outfit: selectedOutfit.name,
            brand: selectedOutfit.brand,
            component: "llmResponder",
          });
        } else {
          logger.warn("Invalid outfit index from LLM", {
            index: referenceOutfitIndex,
            availableCount: persona.referenceOutfits.length,
            component: "llmResponder",
          });
        }
      }

      // Fall back to first matching outfit if no valid index
      if (!selectedOutfit && outfitsToUse.length > 0) {
        selectedOutfit = outfitsToUse[0];
      }

      // Extract image URL from the selected outfit
      referenceImageUrls = selectedOutfit
        ? [selectedOutfit.imageUrl].filter((url) => url)
        : [];

      logger.info("Found reference outfits for style generation", {
        totalReferenceOutfits: persona.referenceOutfits.length,
        matchingOutfits: matchingOutfits.length,
        usingReferenceImages: referenceImageUrls.length,
        selectedOutfit: outfitsToUse[0]?.name || "unknown",
        selectedBrand: outfitsToUse[0]?.brand || "unknown",
        component: "llmResponder",
      });
    } else {
      logger.info("Style generation mode", {
        useReferenceOutfit,
        hasReferenceOutfits: !!persona?.referenceOutfits?.length,
        reason: !useReferenceOutfit
          ? "LLM chose text-based generation"
          : "No reference outfits available",
        component: "llmResponder",
      });
    }

    // Call the style generation service with reference images
    const result = await falService.generateStyleSuggestion(
      imageUrl,
      prompt,
      avatarId,
      callSessionId,
      referenceImageUrls,
    );

    // Log to database
    await pool.query(
      `INSERT INTO style_generations (session_id, avatar_id, original_image_url, generated_image_url, prompt, created_at)
       VALUES ($1, $2, $3, $4, $5, NOW())`,
      [callSessionId, avatarId, imageUrl, result.generatedImageUrl, prompt],
    );

    // Emit the generated image through llm_response_complete like music generation
    socket.emit("llm_response_complete", {
      fullResponse: "Here's your fresh new look! 🎨",
      avatarId,
      complete: true,
      styleGeneration: {
        type: "completion",
        imageUrl: result.generatedImageUrl,
        description: "AI-generated style suggestion",
        prompt: prompt,
        generatingMessageId,
      },
    });

    logger.info("Style generation completed", {
      avatarId,
      callSessionId,
      component: "llmResponder",
    });

    // Generate a response from the LLM about the style suggestion
    const styleResponsePrompt = `You just created a visual style transformation for the user. The transformation was: "${prompt}". 
    
    Respond in EXACTLY 15 words or less. Be encouraging about the style change.`;

    try {
      const styleResponse = await createCompletion(
        persona.systemPrompt,
        styleResponsePrompt,
        {
          model: persona.model || "gpt-4o-mini",
          maxTokens: 150,
          temperature: 0.8,
        },
      );

      // Emit the completion message with the generated image
      socket.emit("llm_response_complete", {
        fullResponse: styleResponse,
        avatarId,
        complete: true,
        styleGeneration: {
          type: "completion",
          imageUrl: result.generatedImageUrl,
          description: result.transformation,
          generatingMessageId,
        },
      });

      // Don't save here - the response is already saved by updateTranscript in the main flow

      // Also trigger TTS for the response
      if (socket.ttsEnabled) {
        const voiceSettings = getVoiceSettingsForPersona(persona);
        await publishTTS(socket, styleResponse, voiceSettings);
      }
    } catch (error) {
      logger.error("Failed to generate style response", {
        error: error.message,
        avatarId,
        callSessionId,
      });

      // Fallback response
      const fallbackResponse =
        "Here's your new look! I've transformed your outfit as requested. This style gives you a more polished and contemporary appearance.";
      socket.emit("llm_response_complete", {
        fullResponse: fallbackResponse,
        avatarId,
        complete: true,
        styleGeneration: {
          type: "completion",
          imageUrl: result.generatedImageUrl,
          description: result.transformation,
          generatingMessageId,
        },
      });
    }
  } catch (error) {
    logger.error("Failed to generate style suggestion", {
      error: error.message,
      avatarId,
      callSessionId,
      component: "llmResponder",
    });

    // Emit error to client
    socket.emit("style_suggestion_error", {
      avatarId,
      error: "Failed to generate style suggestion",
    });
  }
}
