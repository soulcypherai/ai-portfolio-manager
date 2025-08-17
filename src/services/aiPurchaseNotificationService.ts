/**
 * AI Purchase Notification Service
 * Handles real-time toast notifications for AI-initiated token purchases
 */

import { toast } from 'sonner';
import { io, Socket } from 'socket.io-client';
import API_CONFIG from '@/config/api';

interface AIPurchaseProgress {
  purchaseId: string;
  tokenSymbol: string;
  amount: number;
  currentStep: string;
  progress: number;
  message: string;
  error?: string;
  txHash?: string;
  fromChain?: string;
  toChain?: string;
  timestamp: string;
}

interface AIPurchaseResult {
  purchaseId: string;
  success: boolean;
  tokenSymbol: string;
  amount: number;
  finalAmount?: number;
  txHash?: string;
  totalCost?: number;
  error?: string;
  timestamp: string;
}

class AIPurchaseNotificationService {
  private socket: Socket | null = null;
  private isConnected = false;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 5;
  private activeToasts = new Map<string, string | number>(); // purchaseId -> toastId

  /**
   * Initialize the WebSocket connection for AI purchase notifications
   */
  public initialize(userId: string, accessToken: string): void {
    if (this.socket) {
      this.disconnect();
    }

    const serverUrl = API_CONFIG.getServerUrl();
    console.log('🤖 AI Purchase Notifications: Initializing WebSocket connection', {
      serverUrl: `${serverUrl}/balance`,
      userId
    });

    this.socket = io(`${serverUrl}/balance`, {
      auth: {
        token: accessToken,
      },
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: this.maxReconnectAttempts,
      reconnectionDelay: 1000,
    });

    this.setupEventListeners();
  }

  /**
   * Setup WebSocket event listeners for AI purchase events
   */
  private setupEventListeners(): void {
    if (!this.socket) return;

    this.socket.on('connect', () => {
      console.log('🤖 AI Purchase Notifications: WebSocket connected');
      this.isConnected = true;
      this.reconnectAttempts = 0;
      
      // Show connection success if this was a reconnection
      if (this.reconnectAttempts > 0) {
        toast.success('AI Purchase notifications reconnected', {
          duration: 2000,
        });
      }
    });

    this.socket.on('disconnect', () => {
      console.log('🤖 AI Purchase Notifications: WebSocket disconnected');
      this.isConnected = false;
    });

    this.socket.on('connect_error', (error) => {
      console.error('🤖 AI Purchase Notifications: Connection error:', error);
      this.reconnectAttempts++;
      
      if (this.reconnectAttempts <= this.maxReconnectAttempts) {
        toast.error(`AI notifications connection failed (attempt ${this.reconnectAttempts}/${this.maxReconnectAttempts})`, {
          duration: 3000,
        });
      }
    });

    // AI Purchase Started Event
    this.socket.on('ai-token-purchase-started', (data: { 
      purchaseId: string; 
      tokenSymbol: string; 
      amount: number;
      budget: number;
    }) => {
      console.log('🤖 AI Purchase Started:', data);
      
      const toastId = toast.loading(
        `AI is purchasing ${data.amount} ${data.tokenSymbol}...`,
        {
          description: `Budget: $${data.budget.toFixed(2)}`,
          duration: Infinity, // Keep until purchase completes
        }
      );
      
      this.activeToasts.set(data.purchaseId, toastId);
    });

    // AI Purchase Progress Event
    this.socket.on('ai-purchase-progress', (data: AIPurchaseProgress) => {
      console.log('🤖 AI Purchase Progress:', data);
      
      const existingToastId = this.activeToasts.get(data.purchaseId);
      
      if (existingToastId) {
        // Dismiss previous toast and create new one with progress
        toast.dismiss(existingToastId);
      }
      
      const progressMessage = this.formatProgressMessage(data);
      const toastId = toast.loading(progressMessage, {
        description: `${data.progress}% complete - ${data.message}`,
        duration: Infinity,
      });
      
      this.activeToasts.set(data.purchaseId, toastId);
    });

    // AI Purchase Completed Event
    this.socket.on('ai-purchase-completed', (data: AIPurchaseResult) => {
      console.log('🤖 AI Purchase Completed:', data);
      
      const existingToastId = this.activeToasts.get(data.purchaseId);
      if (existingToastId) {
        toast.dismiss(existingToastId);
        this.activeToasts.delete(data.purchaseId);
      }
      
      if (data.success) {
        toast.success(
          `AI successfully purchased ${data.finalAmount || data.amount} ${data.tokenSymbol}!`,
          {
            description: `Total cost: $${data.totalCost?.toFixed(2) || 'N/A'}${data.txHash ? ` • TX: ${data.txHash.slice(0, 8)}...` : ''}`,
            duration: 6000,
            action: data.txHash ? {
              label: 'View TX',
              onClick: () => this.openTransaction(data.txHash!),
            } : undefined,
          }
        );
      } else {
        toast.error(
          `AI purchase of ${data.tokenSymbol} failed`,
          {
            description: data.error || 'Unknown error occurred',
            duration: 8000,
          }
        );
      }
    });

    // AI Purchase Failed Event
    this.socket.on('ai-purchase-failed', (data: AIPurchaseResult) => {
      console.log('🤖 AI Purchase Failed:', data);
      
      const existingToastId = this.activeToasts.get(data.purchaseId);
      if (existingToastId) {
        toast.dismiss(existingToastId);
        this.activeToasts.delete(data.purchaseId);
      }
      
      toast.error(
        `AI purchase of ${data.tokenSymbol} failed`,
        {
          description: data.error || 'Purchase could not be completed',
          duration: 8000,
        }
      );
    });

    // General error handling
    this.socket.on('error', (error) => {
      console.error('🤖 AI Purchase Notifications: Socket error:', error);
      toast.error('AI purchase notification error', {
        description: 'Some notifications may not be delivered',
        duration: 4000,
      });
    });
  }

  /**
   * Format progress message based on current step
   */
  private formatProgressMessage(data: AIPurchaseProgress): string {
    const baseMessage = `AI purchasing ${data.tokenSymbol}`;
    
    switch (data.currentStep.toLowerCase()) {
      case 'calculating_strategy':
        return `${baseMessage} - Calculating optimal strategy...`;
      case 'checking_balances':
        return `${baseMessage} - Checking account balances...`;
      case 'executing_purchase':
        return `${baseMessage} - Executing purchase...`;
      case 'waiting_confirmation':
        return `${baseMessage} - Waiting for confirmation...`;
      case 'bridging':
        return `${baseMessage} - Bridging${data.fromChain && data.toChain ? ` from ${data.fromChain} to ${data.toChain}` : ''}...`;
      case 'swapping':
        return `${baseMessage} - Swapping tokens...`;
      case 'finalizing':
        return `${baseMessage} - Finalizing transaction...`;
      default:
        return `${baseMessage} - ${data.message || 'Processing...'}`;
    }
  }

  /**
   * Open transaction in block explorer
   */
  private openTransaction(txHash: string): void {
    // Default to Ethereum mainnet - could be enhanced to detect chain
    const explorerUrl = `https://etherscan.io/tx/${txHash}`;
    window.open(explorerUrl, '_blank', 'noopener,noreferrer');
  }

  /**
   * Show manual notification for AI purchase initiation
   */
  public showPurchaseInitiated(tokenSymbol: string, amount: number, budget: number): void {
    toast.info(
      `AI purchase request received`,
      {
        description: `Preparing to buy ${amount} ${tokenSymbol} with $${budget.toFixed(2)} budget`,
        duration: 4000,
      }
    );
  }

  /**
   * Show notification for insufficient budget
   */
  public showInsufficientBudget(tokenSymbol: string, required: number, available: number): void {
    toast.error(
      `Insufficient budget for ${tokenSymbol} purchase`,
      {
        description: `Required: $${required.toFixed(2)} • Available: $${available.toFixed(2)}`,
        duration: 6000,
      }
    );
  }

  /**
   * Show notification for AI purchase strategy
   */
  public showPurchaseStrategy(strategy: {
    tokenSymbol: string;
    totalAmount: number;
    estimatedCost: number;
    route: string[];
    steps: number;
  }): void {
    toast.info(
      `AI found optimal purchase strategy for ${strategy.tokenSymbol}`,
      {
        description: `${strategy.steps} steps via ${strategy.route.join(' → ')} • Est. cost: $${strategy.estimatedCost.toFixed(2)}`,
        duration: 5000,
      }
    );
  }

  /**
   * Disconnect from WebSocket
   */
  public disconnect(): void {
    if (this.socket) {
      console.log('🤖 AI Purchase Notifications: Disconnecting WebSocket');
      
      // Dismiss all active toasts
      this.activeToasts.forEach((toastId) => {
        toast.dismiss(toastId);
      });
      this.activeToasts.clear();
      
      this.socket.disconnect();
      this.socket = null;
      this.isConnected = false;
    }
  }

  /**
   * Check if the service is connected
   */
  public getConnectionStatus(): boolean {
    return this.isConnected;
  }

  /**
   * Force reconnection
   */
  public reconnect(): void {
    if (this.socket) {
      this.socket.disconnect();
      this.socket.connect();
    }
  }
}

// Export singleton instance
export const aiPurchaseNotificationService = new AIPurchaseNotificationService();
export default aiPurchaseNotificationService;
