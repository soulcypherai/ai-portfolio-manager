/**
 * AI Purchase System Test Component
 * For testing and demonstrating AI token purchase functionality
 */

import { useState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/contexts/AuthContext';
import { useAIPurchaseNotifications } from '@/hooks/useAIPurchaseNotifications';
import { aiTokenPurchaseIntegration } from '@/services/aiTokenPurchaseIntegration';
import { Loader, CheckCircle, AlertCircle, TrendingUp } from 'lucide-react';

interface TestResult {
  type: 'success' | 'error' | 'info';
  message: string;
  timestamp: string;
}

export function AIPurchaseTestComponent() {
  const { user, token } = useAuth();
  const [isConnected, setIsConnected] = useState(false);
  const [testResults, setTestResults] = useState<TestResult[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [testMessage, setTestMessage] = useState('buy 10 DOGE');

  // Initialize AI purchase notifications
  const {
    isConnected: notificationConnected,
    showPurchaseInitiated,
    showInsufficientBudget,
    showPurchaseStrategy,
  } = useAIPurchaseNotifications();

  useEffect(() => {
    setIsConnected(notificationConnected);
  }, [notificationConnected]);

  const addTestResult = (type: TestResult['type'], message: string) => {
    setTestResults(prev => [...prev, {
      type,
      message,
      timestamp: new Date().toLocaleTimeString()
    }]);
  };

  const testGetBalances = async () => {
    setIsLoading(true);
    addTestResult('info', 'Testing balance retrieval...');
    
    try {
      const result = await aiTokenPurchaseIntegration.getUserBalances(token || undefined);
      if (result.success) {
        addTestResult('success', `✅ Retrieved balances: $${result.totalBalance.toFixed(2)} across ${result.balances.length} chains`);
      } else {
        addTestResult('error', `❌ Balance retrieval failed: ${result.error}`);
      }
    } catch (error) {
      addTestResult('error', `❌ Balance test error: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
    
    setIsLoading(false);
  };

  const testGetMaxBuyAmount = async () => {
    setIsLoading(true);
    addTestResult('info', 'Testing max buy amount for DOGE with $100 budget...');
    
    try {
      const result = await aiTokenPurchaseIntegration.getMaxBuyAmount('DOGE', 100, token || undefined);
      if (result.success) {
        addTestResult('success', `✅ Max buy amount: ${result.maxAmount} DOGE for ~$${result.estimatedCost.toFixed(2)}`);
      } else {
        addTestResult('error', `❌ Max buy amount failed: ${result.error}`);
      }
    } catch (error) {
      addTestResult('error', `❌ Max buy amount error: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
    
    setIsLoading(false);
  };

  const testGetPurchaseStrategy = async () => {
    setIsLoading(true);
    addTestResult('info', 'Testing purchase strategy for 10 DOGE...');
    
    try {
      const result = await aiTokenPurchaseIntegration.getPurchaseStrategy('DOGE', 10, 100, token || undefined);
      if (result.feasible) {
        addTestResult('success', `✅ Strategy found: ${result.steps} steps via ${result.route.join(' → ')} (~$${result.estimatedCost.toFixed(2)})`);
        showPurchaseStrategy(result);
      } else {
        addTestResult('error', `❌ No feasible strategy: ${result.reason}`);
      }
    } catch (error) {
      addTestResult('error', `❌ Strategy test error: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
    
    setIsLoading(false);
  };

  const testGetTrendingTokens = async () => {
    setIsLoading(true);
    addTestResult('info', 'Testing trending tokens retrieval...');
    
    try {
      const result = await aiTokenPurchaseIntegration.getTrendingTokens(token || undefined);
      if (result.success && result.tokens.length > 0) {
        addTestResult('success', `✅ Retrieved ${result.tokens.length} trending tokens`);
        const topTokens = result.tokens.slice(0, 3).map(t => `${t.symbol} ($${t.price.toFixed(4)})`).join(', ');
        addTestResult('info', `Top tokens: ${topTokens}`);
      } else {
        addTestResult('error', `❌ Trending tokens failed: ${result.error || 'No tokens returned'}`);
      }
    } catch (error) {
      addTestResult('error', `❌ Trending tokens error: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
    
    setIsLoading(false);
  };

  const testMessageProcessing = async () => {
    setIsLoading(true);
    addTestResult('info', `Testing AI message processing: "${testMessage}"`);
    
    try {
      const result = await aiTokenPurchaseIntegration.processMessage(testMessage, token || undefined);
      if (result) {
        addTestResult('success', `✅ AI detected purchase intent: ${result}`);
      } else {
        addTestResult('info', `ℹ️ No purchase intent detected in message`);
      }
    } catch (error) {
      addTestResult('error', `❌ Message processing error: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
    
    setIsLoading(false);
  };

  const testNotifications = () => {
    addTestResult('info', 'Testing notification system...');
    
    // Test different notification types
    showPurchaseInitiated('DOGE', 10, 100);
    setTimeout(() => showInsufficientBudget('DOGE', 150, 100), 2000);
    setTimeout(() => showPurchaseStrategy({
      tokenSymbol: 'DOGE',
      totalAmount: 10,
      estimatedCost: 95.5,
      route: ['Base', 'Ethereum'],
      steps: 2
    }), 4000);
    
    addTestResult('success', '✅ Notification tests initiated (check toast messages)');
  };

  const clearResults = () => {
    setTestResults([]);
  };

  const runAllTests = async () => {
    clearResults();
    addTestResult('info', '🚀 Starting comprehensive AI Purchase System tests...');
    
    await testGetTrendingTokens();
    await new Promise(resolve => setTimeout(resolve, 1000)); // Wait 1 second between tests
    
    await testGetBalances();
    await new Promise(resolve => setTimeout(resolve, 1000));
    
    await testGetMaxBuyAmount();
    await new Promise(resolve => setTimeout(resolve, 1000));
    
    await testGetPurchaseStrategy();
    await new Promise(resolve => setTimeout(resolve, 1000));
    
    await testMessageProcessing();
    await new Promise(resolve => setTimeout(resolve, 1000));
    
    testNotifications();
    
    addTestResult('success', '✅ All tests completed!');
  };

  if (!user || !token) {
    return (
      <div className="w-full max-w-2xl mx-auto p-6 bg-white rounded-lg shadow-md">
        <div className="flex items-center gap-2 mb-4">
          <AlertCircle className="h-5 w-5 text-amber-500" />
          <h3 className="text-lg font-semibold">Authentication Required</h3>
        </div>
        <p className="text-gray-600">Please log in to test AI purchase functionality.</p>
      </div>
    );
  }

  return (
    <div className="w-full max-w-4xl mx-auto space-y-6">
      {/* Connection Status */}
      <div className="bg-white rounded-lg shadow-md p-6">
        <div className="flex items-center gap-2 mb-4">
          <TrendingUp className="h-5 w-5" />
          <h2 className="text-lg font-semibold">AI Purchase System Test Console</h2>
        </div>
        <p className="text-gray-600 mb-4">Test and validate AI token purchase functionality</p>
        <div className="flex items-center gap-4">
          <span className={`px-3 py-1 rounded-full text-sm font-medium ${
            isConnected ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-800'
          }`}>
            {isConnected ? '✅ Notifications Connected' : '⏳ Connecting...'}
          </span>
          <span className={`px-3 py-1 rounded-full text-sm font-medium ${
            aiTokenPurchaseIntegration.isReady() ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-800'
          }`}>
            {aiTokenPurchaseIntegration.isReady() ? '✅ AI Integration Ready' : '⏳ Initializing...'}
          </span>
        </div>
      </div>

      {/* Test Controls */}
      <div className="bg-white rounded-lg shadow-md p-6">
        <h3 className="text-lg font-semibold mb-4">Test Controls</h3>
        <div className="space-y-4">
          <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
            <Button 
              onClick={testGetTrendingTokens}
              disabled={isLoading}
              className="bg-purple-100 text-purple-800 hover:bg-purple-200"
            >
              Test Trending
            </Button>
            <Button 
              onClick={testGetBalances}
              disabled={isLoading}
              className="bg-gray-100 text-gray-800 hover:bg-gray-200"
            >
              Test Balances
            </Button>
            <Button 
              onClick={testGetMaxBuyAmount}
              disabled={isLoading}
              className="bg-gray-100 text-gray-800 hover:bg-gray-200"
            >
              Test Max Buy
            </Button>
            <Button 
              onClick={testGetPurchaseStrategy}
              disabled={isLoading}
              className="bg-gray-100 text-gray-800 hover:bg-gray-200"
            >
              Test Strategy
            </Button>
            <Button 
              onClick={testNotifications}
              disabled={isLoading}
              className="bg-gray-100 text-gray-800 hover:bg-gray-200"
            >
              Test Notifications
            </Button>
          </div>
          
          <div className="flex gap-2 flex-wrap">
            <Input
              className="flex-1 min-w-[200px]"
              placeholder="Enter test message (e.g., 'buy 10 DOGE')"
              value={testMessage}
              onChange={(e) => setTestMessage(e.target.value)}
              disabled={isLoading}
            />
            <Button 
              onClick={testMessageProcessing}
              disabled={isLoading}
              className="bg-gray-100 text-gray-800 hover:bg-gray-200"
            >
              Test Message
            </Button>
          </div>
          
          <div className="flex gap-2 flex-wrap text-sm">
            <span className="text-gray-600">Quick tests:</span>
            <button 
              onClick={() => setTestMessage('show me trending tokens')}
              className="text-blue-600 underline hover:text-blue-800"
              disabled={isLoading}
            >
              trending
            </button>
            <button 
              onClick={() => setTestMessage('I want to buy 5 USD worth of ETH')}
              className="text-blue-600 underline hover:text-blue-800"
              disabled={isLoading}
            >
              purchase
            </button>
            <button 
              onClick={() => setTestMessage('what are my balances?')}
              className="text-blue-600 underline hover:text-blue-800"
              disabled={isLoading}
            >
              balances
            </button>
          </div>
          
          <div className="flex gap-2">
            <Button 
              onClick={runAllTests}
              disabled={isLoading}
              className="flex-1 bg-blue-600 text-white hover:bg-blue-700"
            >
              {isLoading ? (
                <>
                  <Loader className="h-4 w-4 mr-2 animate-spin" />
                  Running Tests...
                </>
              ) : (
                'Run All Tests'
              )}
            </Button>
            <Button 
              onClick={clearResults} 
              className="bg-gray-100 text-gray-800 hover:bg-gray-200"
            >
              Clear Results
            </Button>
          </div>
        </div>
      </div>

      {/* Test Results */}
      <div className="bg-white rounded-lg shadow-md p-6">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-semibold">Test Results</h3>
          <span className="text-sm text-gray-600">{testResults.length} results</span>
        </div>
        <div className="space-y-2 max-h-96 overflow-y-auto">
          {testResults.length === 0 ? (
            <p className="text-gray-500 text-center py-4">
              No test results yet. Run some tests to see results here.
            </p>
          ) : (
            testResults.map((result, index) => (
              <div 
                key={index} 
                className={`flex items-start gap-3 p-3 rounded-lg border ${
                  result.type === 'success' ? 'bg-green-50 border-green-200' :
                  result.type === 'error' ? 'bg-red-50 border-red-200' :
                  'bg-blue-50 border-blue-200'
                }`}
              >
                <div className="flex-shrink-0 mt-0.5">
                  {result.type === 'success' ? (
                    <CheckCircle className="h-4 w-4 text-green-600" />
                  ) : result.type === 'error' ? (
                    <AlertCircle className="h-4 w-4 text-red-600" />
                  ) : (
                    <Loader className="h-4 w-4 text-blue-600" />
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <p className={`text-sm ${
                    result.type === 'success' ? 'text-green-800' :
                    result.type === 'error' ? 'text-red-800' :
                    'text-blue-800'
                  }`}>
                    {result.message}
                  </p>
                  <p className="text-xs text-gray-500 mt-1">
                    {result.timestamp}
                  </p>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

export default AIPurchaseTestComponent;
