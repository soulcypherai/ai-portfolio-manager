/**
 * AI Token Purchase Integration Service
 * Integrates AI token purchase capabilities with the existing AvatarChatService
 */

import { aiPurchaseNotificationService } from './aiPurchaseNotificationService';
import API_CONFIG from '@/config/api';

interface TokenPurchaseRequest {
  tokenSymbol: string;
  amount?: number;
  budget: number;
  chain?: string;
  userMessage: string;
}

interface PurchaseStrategy {
  tokenSymbol: string;
  totalAmount: number;
  estimatedCost: number;
  route: string[];
  steps: number;
  feasible: boolean;
  reason?: string;
}

class AITokenPurchaseIntegration {
  private isInitialized = false;
  private serverUrl: string;

  constructor() {
    this.serverUrl = API_CONFIG.getServerUrl();
  }

  /**
   * Initialize the AI token purchase integration
   */
  public initialize(): void {
    if (this.isInitialized) return;

    console.log('🤖 AI Token Purchase Integration: Initializing...');
    this.isInitialized = true;
  }

    /**
   * Get trending tokens for AI display
   */
  public async getTrendingTokens(token?: string): Promise<{
    tokens: Array<{
      symbol: string;
      name: string;
      price: number;
      change24h: number;
      marketCap?: number;
      description?: string;
    }>;
    success: boolean;
    error?: string;
  }> {
    try {
      if (!token) {
        throw new Error('User not authenticated');
      }

      const response = await fetch(`${this.serverUrl}/api/ai/trending-tokens`, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${token}`,
        },
      });

      if (!response.ok) {
        throw new Error(`Failed to get trending tokens: ${response.statusText}`);
      }

      const result = await response.json();
      
      // Check if server returned success format with data nested
      if (result.success && result.data) {
        return {
          tokens: result.data.tokens || [],
          success: true,
        };
      }
      
      // If server returned error format
      if (result.success === false) {
        return {
          tokens: [],
          success: false,
          error: result.error || result.message || 'Unknown error',
        };
      }

      // Fallback: assume old direct format
      return {
        tokens: result.tokens || [],
        success: result.success !== false,
        error: result.error,
      };
    } catch (error) {
      console.error('🤖 AI Token Purchase: Error getting trending tokens:', error);
      return {
        tokens: [],
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  /**
   * Get maximum purchasable amount for a token with given budget
   */
  public async getMaxBuyAmount(tokenSymbol: string, budget: number, token?: string): Promise<{
    maxAmount: number;
    estimatedCost: number;
    success: boolean;
    error?: string;
  }> {
    try {
      if (!token) {
        throw new Error('User not authenticated');
      }

      // For demo purposes, use a mock token address
      // In production, you'd resolve tokenSymbol to actual token address
      // TODO: Resolve tokenSymbol to actual token address and use budget for strategy
      const tokenAddress = '0x4ed4e862860bed51a9570b96d89af5e1b0efefed'; // Mock DOGE address
      const chainId = 8453; // Base chain

      console.log(`🤖 Getting max buy amount for ${tokenSymbol} with $${budget} budget`);

      const response = await fetch(`${this.serverUrl}/api/ai/max-buy-amount?tokenAddress=${tokenAddress}&chainId=${chainId}`, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${token}`,
        },
      });

      if (!response.ok) {
        throw new Error(`Failed to get max buy amount: ${response.statusText}`);
      }

      const result = await response.json();
      
      // Check if server returned success format with data nested
      if (result.success && result.data) {
        return {
          maxAmount: result.data.maxBuyAmount || 0,
          estimatedCost: result.data.totalAvailable || 0,
          success: true,
        };
      }
      
      // If server returned error format
      if (result.success === false) {
        return {
          maxAmount: 0,
          estimatedCost: 0,
          success: false,
          error: result.error || result.message || 'Unknown error',
        };
      }

      // Fallback: assume old direct format
      return {
        maxAmount: result.maxAmount || 0,
        estimatedCost: result.estimatedCost || 0,
        success: result.success !== false,
        error: result.error,
      };
    } catch (error) {
      console.error('🤖 AI Token Purchase: Error getting max buy amount:', error);
      return {
        maxAmount: 0,
        estimatedCost: 0,
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  /**
   * Get user's current balances across all chains
   */
  public async getUserBalances(token?: string): Promise<{
    balances: Array<{
      chainId: number;
      chainName: string;
      balance: number;
    }>;
    totalBalance: number;
    success: boolean;
    error?: string;
  }> {
    try {
      if (!token) {
        throw new Error('User not authenticated');
      }

      const response = await fetch(`${this.serverUrl}/api/ai/balances`, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${token}`,
        },
      });

      if (!response.ok) {
        throw new Error(`Failed to get balances: ${response.statusText}`);
      }

      const result = await response.json();
      
      // Check if server returned success format with data nested
      if (result.success && result.data) {
        return {
          balances: result.data.balances || [],
          totalBalance: result.data.totalBalance || 0,
          success: true,
        };
      }
      
      // If server returned error format
      if (result.success === false) {
        return {
          balances: [],
          totalBalance: 0,
          success: false,
          error: result.error || result.message || 'Unknown error',
        };
      }

      // Fallback: assume old direct format
      return {
        balances: result.balances || [],
        totalBalance: result.totalBalance || 0,
        success: result.success !== false,
        error: result.error,
      };
    } catch (error) {
      console.error('🤖 AI Token Purchase: Error getting balances:', error);
      return {
        balances: [],
        totalBalance: 0,
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  /**
   * Get optimal purchase strategy for a token
   */
  public async getPurchaseStrategy(tokenSymbol: string, amount: number, budget: number, token?: string): Promise<PurchaseStrategy> {
    try {
      if (!token) {
        throw new Error('User not authenticated');
      }

      // For demo purposes, use a mock token address and calculate USD amount
      // In production, you'd resolve tokenSymbol to actual token address and use current prices
      const tokenAddress = '0x4ed4e862860bed51a9570b96d89af5e1b0efefed'; // Mock DOGE address
      const chainId = 8453; // Base chain
      const amountUSD = Math.min(budget, amount * 0.1); // Mock price of $0.1 per DOGE

      console.log(`🤖 Getting purchase strategy for ${amount} ${tokenSymbol} (~$${amountUSD.toFixed(2)}) with $${budget} budget`);

      const response = await fetch(`${this.serverUrl}/api/ai/purchase-strategy?tokenAddress=${tokenAddress}&chainId=${chainId}&amountUSD=${amountUSD}`, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${token}`,
        },
      });

      if (!response.ok) {
        throw new Error(`Failed to get purchase strategy: ${response.statusText}`);
      }

      const result = await response.json();
      
      // Check if server returned success format with data nested
      if (result.success && result.data) {
        const data = result.data;
        return {
          tokenSymbol,
          totalAmount: amount,
          feasible: data.viable || false,
          estimatedCost: data.amountRequested || amountUSD,
          steps: data.executionPlan?.bridgeRequired ? 2 : 1,
          route: data.executionPlan?.bridgeRequired 
            ? [data.executionPlan.sourceChain, data.executionPlan.targetChain]
            : [data.executionPlan?.targetChain || 'Base'],
          reason: data.viable ? 'Strategy found' : 'Insufficient balance'
        };
      }
      
      // If server returned error format
      if (result.success === false) {
        return {
          tokenSymbol,
          totalAmount: amount,
          feasible: false,
          estimatedCost: 0,
          steps: 0,
          route: [],
          reason: result.error || result.message || 'Unknown error'
        };
      }

      // Fallback: assume old direct format
      return {
        tokenSymbol,
        totalAmount: amount,
        feasible: result.feasible || false,
        estimatedCost: result.estimatedCost || 0,
        steps: result.steps || 0,
        route: result.route || [],
        reason: result.reason || 'Unknown'
      };
    } catch (error) {
      console.error('🤖 AI Token Purchase: Error getting strategy:', error);
      return {
        tokenSymbol,
        totalAmount: amount,
        feasible: false,
        estimatedCost: 0,
        steps: 0,
        route: [],
        reason: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  }

  /**
   * Execute a token purchase
   */
  public async executePurchase(request: TokenPurchaseRequest, token?: string): Promise<{
    success: boolean;
    purchaseId?: string;
    message: string;
  }> {
    try {
      if (!token) {
        throw new Error('User not authenticated');
      }

      // Show initiation notification
      aiPurchaseNotificationService.showPurchaseInitiated(
        request.tokenSymbol,
        request.amount || 0,
        request.budget
      );

      const response = await fetch(`${this.serverUrl}/api/ai/execute-purchase`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
        },
        body: JSON.stringify(request),
      });

      if (!response.ok) {
        throw new Error(`Failed to execute purchase: ${response.statusText}`);
      }

      const result = await response.json();
      
      if (result.success) {
        return {
          success: true,
          purchaseId: result.purchaseId,
          message: `AI purchase of ${request.tokenSymbol} has been initiated! I'll keep you updated on the progress.`,
        };
      } else {
        return {
          success: false,
          message: result.error || 'Purchase could not be executed',
        };
      }
    } catch (error) {
      console.error('🤖 AI Token Purchase: Error executing purchase:', error);
      return {
        success: false,
        message: error instanceof Error ? error.message : 'Unknown error occurred',
      };
    }
  }

  /**
   * Process AI messages to detect token purchase requests
   */
  public async processMessage(message: string, token?: string): Promise<string | null> {
    const lowerMessage = message.toLowerCase();
    
    // Detect trending tokens request
    const trendingPatterns = [
      /show.*trending.*tokens?/i,
      /what.*trending/i,
      /popular.*tokens?/i,
      /hot.*tokens?/i,
      /trending.*crypto/i,
      /top.*tokens?/i,
      /best.*tokens?.*buy/i,
    ];

    for (const pattern of trendingPatterns) {
      if (pattern.test(message)) {
        const result = await this.getTrendingTokens(token);
        if (result.success && result.tokens.length > 0) {
          let response = "📈 Here are the trending tokens right now:\n\n";
          
          result.tokens.slice(0, 5).forEach((token, index) => {
            const changeEmoji = token.change24h >= 0 ? "🟢" : "🔴";
            const changeSign = token.change24h >= 0 ? "+" : "";
            response += `${index + 1}. **${token.symbol}** (${token.name})\n`;
            response += `   💰 $${token.price.toFixed(4)} ${changeEmoji} ${changeSign}${token.change24h.toFixed(2)}%\n\n`;
          });
          
          response += "💡 **If you wish to buy any of these tokens, just let me know!**\n";
          response += "For example, say: *'I want to buy 10 USD worth of ETH'*";
          
          return response;
        } else {
          return "I couldn't fetch trending tokens right now. Please try again in a moment.";
        }
      }
    }
    
    // Detect token purchase intent
    const purchasePatterns = [
      /buy\s+(\d+(?:\.\d+)?)\s+(\w+)/i,
      /purchase\s+(\d+(?:\.\d+)?)\s+(\w+)/i,
      /get\s+(\d+(?:\.\d+)?)\s+(\w+)/i,
      /invest\s+\$?(\d+(?:\.\d+)?)\s+in\s+(\w+)/i,
      /spend\s+\$?(\d+(?:\.\d+)?)\s+on\s+(\w+)/i,
      /i\s+want.*buy.*\$?(\d+(?:\.\d+)?).*(?:worth of|of)\s+(\w+)/i,
    ];

    for (const pattern of purchasePatterns) {
      const match = message.match(pattern);
      if (match) {
        const [, amountOrBudget, tokenSymbol] = match;
        
        // Determine if it's amount or budget based on context
        const isBudget = lowerMessage.includes('$') || lowerMessage.includes('dollar') || 
                        lowerMessage.includes('invest') || lowerMessage.includes('spend') ||
                        lowerMessage.includes('worth of');
        
        const request: TokenPurchaseRequest = {
          tokenSymbol: tokenSymbol.toUpperCase(),
          budget: isBudget ? parseFloat(amountOrBudget) : 100, // Default budget
          amount: isBudget ? undefined : parseFloat(amountOrBudget),
          userMessage: message,
        };

        // Execute the purchase
        const result = await this.executePurchase(request, token);
        return result.message;
      }
    }

    // Detect balance inquiries
    const balancePatterns = [
      /what.*balance/i,
      /how much.*money/i,
      /available.*funds/i,
      /account.*balance/i,
    ];

    for (const pattern of balancePatterns) {
      if (pattern.test(message)) {
        const balances = await this.getUserBalances(token);
        if (balances.success) {
          return `Your current balance is $${balances.totalBalance.toFixed(2)} across ${balances.balances.length} chains. You can use this to purchase tokens!`;
        } else {
          return `I couldn't retrieve your balance right now. Please try again later.`;
        }
      }
    }

    // Detect strategy requests
    const strategyPatterns = [
      /how.*buy\s+(\w+)/i,
      /best.*way.*get\s+(\w+)/i,
      /strategy.*(\w+)/i,
    ];

    for (const pattern of strategyPatterns) {
      const match = message.match(pattern);
      if (match) {
        const [, tokenSymbol] = match;
        const strategy = await this.getPurchaseStrategy(tokenSymbol.toUpperCase(), 1, 100, token);
        
        if (strategy.feasible) {
          aiPurchaseNotificationService.showPurchaseStrategy(strategy);
          return `I found an optimal strategy to buy ${tokenSymbol.toUpperCase()}! It will take ${strategy.steps} steps via ${strategy.route.join(' → ')} with an estimated cost of $${strategy.estimatedCost.toFixed(2)}.`;
        } else {
          return `I couldn't find a good strategy to buy ${tokenSymbol.toUpperCase()} right now. ${strategy.reason || 'Please try again later.'}`;
        }
      }
    }

    return null; // No token purchase intent detected
  }

  /**
   * Handle AI avatar responses to include token purchase capabilities
   */
  public async enhanceAvatarResponse(originalResponse: string, userMessage: string, token?: string): Promise<string> {
    // Try to process the user message for token purchase intent
    const purchaseResponse = await this.processMessage(userMessage, token);
    
    if (purchaseResponse) {
      // If we detected a purchase intent, append the purchase info to the response
      return `${originalResponse}\n\n${purchaseResponse}`;
    }
    
    return originalResponse;
  }

  /**
   * Check if the service is initialized
   */
  public isReady(): boolean {
    return this.isInitialized;
  }
}

// Export singleton instance
export const aiTokenPurchaseIntegration = new AITokenPurchaseIntegration();
export default aiTokenPurchaseIntegration;
