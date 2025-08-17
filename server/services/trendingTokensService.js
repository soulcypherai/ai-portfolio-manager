import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";

import pool from "../db/index.js";
import { logger } from "../lib/cloudwatch-logger.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

class TrendingTokensService {
  constructor() {
    this.CACHE_DURATION_HOURS = 24;
    this.COINGECKO_API_BASE = "https://api.coingecko.com/api/v3";
    this.API_KEY = process.env.COINGECKO_API_KEY;
    this.supportedNetworks = null;

    // Initialize supported networks
    this.loadSupportedNetworks();
  }

  async loadSupportedNetworks() {
    try {
      const networksPath = path.join(
        __dirname,
        "../../supporting-docs/coingecko/supported-networks.json",
      );
      const networksData = await fs.readFile(networksPath, "utf-8");
      this.supportedNetworks = JSON.parse(networksData);
      logger.info("Loaded supported networks for trending tokens", {
        networkCount: this.supportedNetworks.length,
        component: "trendingTokensService",
      });
    } catch (error) {
      logger.error("Failed to load supported networks", {
        error: error.message,
        component: "trendingTokensService",
      });
      throw error;
    }
  }

  /**
   * Get trending tokens data, refreshing if cache is stale
   */
  async getTrendingTokens() {
    try {
      // Check if we have fresh data (less than 24 hours old)
      const existingData = await this.getCachedTrendingTokens();

      if (existingData && existingData.length > 0) {
        const lastUpdate = new Date(existingData[0].last_updated);
        const now = new Date();
        const hoursSinceUpdate = (now - lastUpdate) / (1000 * 60 * 60);

        if (hoursSinceUpdate < this.CACHE_DURATION_HOURS) {
          logger.info("Returning cached trending tokens data", {
            tokenCount: existingData.length,
            hoursSinceUpdate: hoursSinceUpdate.toFixed(2),
            component: "trendingTokensService",
          });
          return existingData;
        }
      }

      // Data is stale or doesn't exist, refresh it
      logger.info("Refreshing trending tokens data", {
        component: "trendingTokensService",
      });

      return await this.refreshTrendingTokensData();
    } catch (error) {
      logger.error("Error getting trending tokens", {
        error: error.message,
        component: "trendingTokensService",
      });
      throw error;
    }
  }

  /**
   * Get cached trending tokens from database
   */
  async getCachedTrendingTokens() {
    const result = await pool.query(`
      SELECT *
      FROM "TrendingTokens"
      ORDER BY price_change_percentage_24h DESC NULLS LAST
    `);

    return result.rows;
  }

  /**
   * Refresh trending tokens data from CoinGecko APIs
   */
  async refreshTrendingTokensData() {
    try {
      // Ensure networks are loaded
      if (!this.supportedNetworks) {
        await this.loadSupportedNetworks();
      }

      // Step 1: Fetch trending pools for each network
      const allTokens = [];

      for (const network of this.supportedNetworks) {
        try {
          const networkTokens =
            await this.fetchTrendingPoolsForNetwork(network);
          allTokens.push(...networkTokens);
        } catch (error) {
          logger.error(
            `Failed to fetch trending pools for network: ${network.id}`,
            {
              error: error.message,
              networkId: network.id,
              component: "trendingTokensService",
            },
          );
          // Continue with other networks even if one fails
        }
      }

      // Step 2: Remove duplicates based on coingecko_coin_id
      const uniqueTokens = this.removeDuplicateTokens(allTokens);

      // Step 3: Fetch market data for all unique tokens
      const tokensWithMarketData =
        await this.fetchMarketDataForTokens(uniqueTokens);

      // Step 4: Store in database
      await this.storeTrendingTokens(tokensWithMarketData);

      logger.info("Successfully refreshed trending tokens data", {
        totalNetworks: this.supportedNetworks.length,
        totalTokensFound: allTokens.length,
        uniqueTokens: uniqueTokens.length,
        tokensWithMarketData: tokensWithMarketData.length,
        component: "trendingTokensService",
      });

      return tokensWithMarketData;
    } catch (error) {
      logger.error("Failed to refresh trending tokens data", {
        error: error.message,
        component: "trendingTokensService",
      });
      throw error;
    }
  }

  /**
   * Fetch trending pools for a specific network
   */
  async fetchTrendingPoolsForNetwork(network) {
    const url = `${this.COINGECKO_API_BASE}/onchain/networks/${network.id}/trending_pools`;
    const params = new URLSearchParams({
      include: "base_token,quote_token",
      page: "1",
    });

    const headers = {};
    if (this.API_KEY) {
      headers["x-cg-demo-api-key"] = this.API_KEY;
    }

    const response = await fetch(`${url}?${params}`, { headers });

    if (!response.ok) {
      throw new Error(
        `CoinGecko API error: ${response.status} ${response.statusText}`,
      );
    }

    const data = await response.json();
    const tokens = [];

    // Extract tokens from the "included" array, filtering for type="token"
    if (data.included && Array.isArray(data.included)) {
      for (const item of data.included) {
        if (item.type === "token" && item.attributes) {
          const attrs = item.attributes;

          // Only include tokens with coingecko_coin_id
          if (attrs.coingecko_coin_id) {
            tokens.push({
              coingecko_coin_id: attrs.coingecko_coin_id,
              token_address: attrs.address,
              chain_id: network.id,
              chain_name: network.attributes.name,
              name: attrs.name,
              symbol: attrs.symbol,
              image_url: attrs.image_url,
              decimals: attrs.decimals,
            });
          }
        }
      }
    }

    logger.info(
      `Fetched ${tokens.length} tokens from ${network.attributes.name}`,
      {
        networkId: network.id,
        tokenCount: tokens.length,
        component: "trendingTokensService",
      },
    );

    return tokens;
  }

  /**
   * Remove duplicate tokens based on coingecko_coin_id
   */
  removeDuplicateTokens(tokens) {
    const seen = new Set();
    const unique = [];

    for (const token of tokens) {
      if (!seen.has(token.coingecko_coin_id)) {
        seen.add(token.coingecko_coin_id);
        unique.push(token);
      }
    }

    logger.info("Removed duplicate tokens", {
      originalCount: tokens.length,
      uniqueCount: unique.length,
      duplicatesRemoved: tokens.length - unique.length,
      component: "trendingTokensService",
    });

    return unique;
  }

  /**
   * Fetch market data for tokens using CoinGecko /coins/markets endpoint
   */
  async fetchMarketDataForTokens(tokens) {
    if (tokens.length === 0) return [];

    // Extract all coingecko_coin_ids
    const coinIds = tokens.map((token) => token.coingecko_coin_id).join(",");

    const url = `${this.COINGECKO_API_BASE}/coins/markets`;
    const params = new URLSearchParams({
      vs_currency: "usd",
      ids: coinIds,
      order: "market_cap_desc",
      per_page: "250",
      page: "1",
      sparkline: "false",
      price_change_percentage: "24h",
    });

    const headers = {};
    if (this.API_KEY) {
      headers["x-cg-demo-api-key"] = this.API_KEY;
    }

    const response = await fetch(`${url}?${params}`, { headers });

    if (!response.ok) {
      throw new Error(
        `CoinGecko markets API error: ${response.status} ${response.statusText}`,
      );
    }

    const marketData = await response.json();

    // Create a map of coingecko_coin_id to market data
    const marketDataMap = {};
    for (const coin of marketData) {
      marketDataMap[coin.id] = coin;
    }

    // Merge token data with market data
    const tokensWithMarketData = [];
    for (const token of tokens) {
      const market = marketDataMap[token.coingecko_coin_id];
      if (market) {
        tokensWithMarketData.push({
          ...token,
          current_price: market.current_price,
          market_cap: market.market_cap,
          market_cap_rank: market.market_cap_rank,
          total_volume: market.total_volume,
          high_24h: market.high_24h,
          low_24h: market.low_24h,
          price_change_24h: market.price_change_24h,
          price_change_percentage_24h: market.price_change_percentage_24h,
          market_cap_change_24h: market.market_cap_change_24h,
          market_cap_change_percentage_24h:
            market.market_cap_change_percentage_24h,
          circulating_supply: market.circulating_supply,
          total_supply: market.total_supply,
          max_supply: market.max_supply,
          ath: market.ath,
          ath_change_percentage: market.ath_change_percentage,
          ath_date: market.ath_date,
          atl: market.atl,
          atl_change_percentage: market.atl_change_percentage,
          atl_date: market.atl_date,
        });
      }
    }

    logger.info("Merged market data with token data", {
      tokensRequested: tokens.length,
      marketDataReceived: marketData.length,
      mergedTokens: tokensWithMarketData.length,
      component: "trendingTokensService",
    });

    return tokensWithMarketData;
  }

  /**
   * Store trending tokens in database
   */
  /**
   * Sanitize numeric values to prevent database overflow
   * PostgreSQL DECIMAL(30,8) can handle up to 1e+21, but we use a safer limit
   * Based on testing, values over ~10 million cause overflow in percentage fields
   */
  sanitizeNumericValue(value, fieldName = "unknown") {
    if (value === null || value === undefined) return null;
    if (typeof value !== "number") return value;
    if (!isFinite(value) || isNaN(value)) return null;

    // Different limits for different field types
    let maxValue;
    if (
      fieldName.includes("percentage") ||
      fieldName.includes("change_percentage")
    ) {
      // Percentage fields: limit to ±1 million percent (still very large)
      maxValue = 1000000;
    } else if (
      fieldName.includes("supply") ||
      fieldName.includes("market_cap")
    ) {
      // Supply and market cap fields: use higher limit
      maxValue = 1e18; // 1 quintillion
    } else {
      // Price fields and others: moderate limit
      maxValue = 1e12; // 1 trillion
    }

    if (Math.abs(value) > maxValue) {
      logger.warn("Value exceeds database limits, capping value", {
        fieldName,
        originalValue: value,
        scientificNotation: value.toExponential(),
        cappedValue: Math.sign(value) * maxValue,
        maxLimit: maxValue,
        component: "trendingTokensService",
      });
      return Math.sign(value) * maxValue;
    }

    return value;
  }

  async storeTrendingTokens(tokens) {
    if (tokens.length === 0) return;

    const client = await pool.connect();

    try {
      // Clear existing data first (in its own transaction)
      await client.query('DELETE FROM "TrendingTokens"');

      // Insert tokens individually to avoid transaction rollback cascading
      let successCount = 0;
      let failureCount = 0;
      const failedTokens = [];

      const insertQuery = `
        INSERT INTO "TrendingTokens" (
          coingecko_coin_id, token_address, chain_id, chain_name, name, symbol, 
          image_url, decimals, current_price, market_cap, market_cap_rank, 
          total_volume, high_24h, low_24h, price_change_24h, price_change_percentage_24h,
          market_cap_change_24h, market_cap_change_percentage_24h, circulating_supply,
          total_supply, max_supply, ath, ath_change_percentage, ath_date, atl,
          atl_change_percentage, atl_date, last_updated
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, NOW())
      `;

      for (const token of tokens) {
        try {
          // Sanitize all numeric fields that could cause overflow
          const sanitizedToken = {
            ...token,
            current_price: this.sanitizeNumericValue(
              token.current_price,
              `${token.symbol}-current_price`,
            ),
            market_cap: this.sanitizeNumericValue(
              token.market_cap,
              `${token.symbol}-market_cap`,
            ),
            total_volume: this.sanitizeNumericValue(
              token.total_volume,
              `${token.symbol}-total_volume`,
            ),
            high_24h: this.sanitizeNumericValue(
              token.high_24h,
              `${token.symbol}-high_24h`,
            ),
            low_24h: this.sanitizeNumericValue(
              token.low_24h,
              `${token.symbol}-low_24h`,
            ),
            price_change_24h: this.sanitizeNumericValue(
              token.price_change_24h,
              `${token.symbol}-price_change_24h`,
            ),
            price_change_percentage_24h: this.sanitizeNumericValue(
              token.price_change_percentage_24h,
              `${token.symbol}-price_change_percentage_24h`,
            ),
            market_cap_change_24h: this.sanitizeNumericValue(
              token.market_cap_change_24h,
              `${token.symbol}-market_cap_change_24h`,
            ),
            market_cap_change_percentage_24h: this.sanitizeNumericValue(
              token.market_cap_change_percentage_24h,
              `${token.symbol}-market_cap_change_percentage_24h`,
            ),
            circulating_supply: this.sanitizeNumericValue(
              token.circulating_supply,
              `${token.symbol}-circulating_supply`,
            ),
            total_supply: this.sanitizeNumericValue(
              token.total_supply,
              `${token.symbol}-total_supply`,
            ),
            max_supply: this.sanitizeNumericValue(
              token.max_supply,
              `${token.symbol}-max_supply`,
            ),
            ath: this.sanitizeNumericValue(token.ath, `${token.symbol}-ath`),
            ath_change_percentage: this.sanitizeNumericValue(
              token.ath_change_percentage,
              `${token.symbol}-ath_change_percentage`,
            ),
            atl: this.sanitizeNumericValue(token.atl, `${token.symbol}-atl`),
            atl_change_percentage: this.sanitizeNumericValue(
              token.atl_change_percentage,
              `${token.symbol}-atl_change_percentage`,
            ),
          };

          await client.query(insertQuery, [
            sanitizedToken.coingecko_coin_id,
            sanitizedToken.token_address,
            sanitizedToken.chain_id,
            sanitizedToken.chain_name,
            sanitizedToken.name,
            sanitizedToken.symbol,
            sanitizedToken.image_url,
            sanitizedToken.decimals,
            sanitizedToken.current_price,
            sanitizedToken.market_cap,
            sanitizedToken.market_cap_rank,
            sanitizedToken.total_volume,
            sanitizedToken.high_24h,
            sanitizedToken.low_24h,
            sanitizedToken.price_change_24h,
            sanitizedToken.price_change_percentage_24h,
            sanitizedToken.market_cap_change_24h,
            sanitizedToken.market_cap_change_percentage_24h,
            sanitizedToken.circulating_supply,
            sanitizedToken.total_supply,
            sanitizedToken.max_supply,
            sanitizedToken.ath,
            sanitizedToken.ath_change_percentage,
            sanitizedToken.ath_date,
            sanitizedToken.atl,
            sanitizedToken.atl_change_percentage,
            sanitizedToken.atl_date,
          ]);

          successCount++;
        } catch (insertError) {
          failureCount++;
          failedTokens.push({
            symbol: token.symbol,
            id: token.coingecko_coin_id,
            error: insertError.message,
          });

          logger.warn("Skipping token due to insertion failure", {
            error: insertError.message,
            tokenSymbol: token.symbol,
            tokenId: token.coingecko_coin_id,
            component: "trendingTokensService",
          });

          // Continue to next token instead of failing completely
          continue;
        }
      }

      // Log results
      logger.info("Completed storing trending tokens", {
        totalTokens: tokens.length,
        successCount,
        failureCount,
        component: "trendingTokensService",
      });

      if (failedTokens.length > 0) {
        logger.warn("Some tokens failed to insert", {
          failedTokens: failedTokens.map((t) => `${t.symbol} (${t.error})`),
          component: "trendingTokensService",
        });
      }
    } catch (error) {
      logger.error("Failed to store trending tokens", {
        error: error.message,
        tokenCount: tokens.length,
        component: "trendingTokensService",
      });
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Get trending tokens formatted for AI agent response
   */
  async getTrendingTokensForAI(limit = 10) {
    const tokens = await this.getTrendingTokens();

    // Sort by 24h price change percentage (descending) and limit results
    const sortedTokens = tokens
      .filter((token) => token.price_change_percentage_24h != null)
      .sort(
        (a, b) => b.price_change_percentage_24h - a.price_change_percentage_24h,
      )
      .slice(0, limit);

    return sortedTokens.map((token) => ({
      name: token.name,
      symbol: token.symbol,
      chain: token.chain_name,
      chainId: token.chain_id,
      address: token.token_address,
      currentPrice: token.current_price,
      priceChange24h: token.price_change_percentage_24h,
      ath: token.ath,
      athChange: token.ath_change_percentage,
    }));
  }

  /**
   * Get cache status information
   */
  async getCacheStatus() {
    try {
      const result = await pool.query(`
        SELECT 
          COUNT(*) as token_count,
          MIN(last_updated) as oldest_update,
          MAX(last_updated) as newest_update,
          COUNT(DISTINCT chain_id) as chain_count
        FROM "TrendingTokens"
      `);

      const status = result.rows[0];

      if (status.token_count > 0) {
        const now = new Date();
        const lastUpdate = new Date(status.newest_update);
        const hoursSinceUpdate = (now - lastUpdate) / (1000 * 60 * 60);

        return {
          tokenCount: parseInt(status.token_count),
          chainCount: parseInt(status.chain_count),
          lastUpdate: status.newest_update,
          hoursSinceUpdate: hoursSinceUpdate,
          isStale: hoursSinceUpdate > this.CACHE_DURATION_HOURS,
        };
      }

      return {
        tokenCount: 0,
        chainCount: 0,
        lastUpdate: null,
        hoursSinceUpdate: null,
        isStale: true,
      };
    } catch (error) {
      logger.error("Error getting cache status", {
        error: error.message,
        component: "trendingTokensService",
      });
      throw error;
    }
  }
}

export default new TrendingTokensService();
