/**
 * AI Purchase Notification Provider
 * Auto-initializes AI purchase notifications when the app loads
 */

import React, { useEffect } from 'react';
import { useAIPurchaseNotifications } from '@/hooks/useAIPurchaseNotifications';
import { aiTokenPurchaseIntegration } from '@/services/aiTokenPurchaseIntegration';

interface AIPurchaseNotificationProviderProps {
  children: React.ReactNode;
}

/**
 * Provider component that automatically initializes AI purchase notifications
 * Should be placed high in the component tree, after AuthProvider
 */
export function AIPurchaseNotificationProvider({ children }: AIPurchaseNotificationProviderProps) {
  // Auto-initialize AI purchase notifications
  useAIPurchaseNotifications({
    autoConnect: true,
    enableNotifications: true,
  });

  // Initialize the AI token purchase integration service
  useEffect(() => {
    aiTokenPurchaseIntegration.initialize();
    console.log('🤖 AI Purchase System: Initialized successfully');
  }, []);

  return <>{children}</>;
}

export default AIPurchaseNotificationProvider;
