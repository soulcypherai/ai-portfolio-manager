/**
 * React Hook for AI Purchase Notifications
 * Manages the lifecycle and integration of AI purchase notifications in React components
 */

import { useEffect, useCallback } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { aiPurchaseNotificationService } from '@/services/aiPurchaseNotificationService';

interface UseAIPurchaseNotificationsOptions {
  autoConnect?: boolean;
  enableNotifications?: boolean;
}

interface UseAIPurchaseNotificationsReturn {
  isConnected: boolean;
  reconnect: () => void;
  disconnect: () => void;
  showPurchaseInitiated: (tokenSymbol: string, amount: number, budget: number) => void;
  showInsufficientBudget: (tokenSymbol: string, required: number, available: number) => void;
  showPurchaseStrategy: (strategy: {
    tokenSymbol: string;
    totalAmount: number;
    estimatedCost: number;
    route: string[];
    steps: number;
  }) => void;
}

/**
 * Custom hook for managing AI purchase notifications
 */
export function useAIPurchaseNotifications(
  options: UseAIPurchaseNotificationsOptions = {}
): UseAIPurchaseNotificationsReturn {
  const { autoConnect = true, enableNotifications = true } = options;
  
  // Get user authentication state
  const { user, token } = useAuth();
  const isAuthenticated = !!user?.id;
  const accessToken = token;

  /**
   * Initialize AI purchase notifications when user is authenticated
   */
  useEffect(() => {
    if (!enableNotifications) return;
    
    if (autoConnect && isAuthenticated && accessToken) {
      console.log('🤖 Initializing AI Purchase Notifications for user:', user?.id);
      aiPurchaseNotificationService.initialize(user!.id, accessToken);
    }

    return () => {
      // Clean up on unmount or when dependencies change
      if (autoConnect) {
        aiPurchaseNotificationService.disconnect();
      }
    };
  }, [isAuthenticated, accessToken, user?.id, autoConnect, enableNotifications]);

  /**
   * Cleanup on component unmount
   */
  useEffect(() => {
    return () => {
      aiPurchaseNotificationService.disconnect();
    };
  }, []);

  /**
   * Manual reconnection function
   */
  const reconnect = useCallback(() => {
    if (isAuthenticated && accessToken) {
      aiPurchaseNotificationService.reconnect();
    }
  }, [isAuthenticated, accessToken]);

  /**
   * Manual disconnection function
   */
  const disconnect = useCallback(() => {
    aiPurchaseNotificationService.disconnect();
  }, []);

  /**
   * Show purchase initiated notification
   */
  const showPurchaseInitiated = useCallback((
    tokenSymbol: string,
    amount: number,
    budget: number
  ) => {
    aiPurchaseNotificationService.showPurchaseInitiated(tokenSymbol, amount, budget);
  }, []);

  /**
   * Show insufficient budget notification
   */
  const showInsufficientBudget = useCallback((
    tokenSymbol: string,
    required: number,
    available: number
  ) => {
    aiPurchaseNotificationService.showInsufficientBudget(tokenSymbol, required, available);
  }, []);

  /**
   * Show purchase strategy notification
   */
  const showPurchaseStrategy = useCallback((strategy: {
    tokenSymbol: string;
    totalAmount: number;
    estimatedCost: number;
    route: string[];
    steps: number;
  }) => {
    aiPurchaseNotificationService.showPurchaseStrategy(strategy);
  }, []);

  return {
    isConnected: aiPurchaseNotificationService.getConnectionStatus(),
    reconnect,
    disconnect,
    showPurchaseInitiated,
    showInsufficientBudget,
    showPurchaseStrategy,
  };
}

export default useAIPurchaseNotifications;
