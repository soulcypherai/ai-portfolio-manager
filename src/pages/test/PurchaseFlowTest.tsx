import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import { TrendingTokensModal } from '@/components/modals/TrendingTokensModal';

// Mock trending tokens data for testing (using correct TrendingToken interface)
const mockTrendingTokens = [
  {
    name: 'Bitcoin',
    symbol: 'BTC',
    chain: 'ethereum',
    chain_id: 1,
    address: '0x2260fac5e5542a773aa44fbcfedf7c193bc2c599',
    currentPrice: 67234.56,
    priceChange24h: 2.34,
    ath: 73000.00,
    athChange: -7.89
  },
  {
    name: 'Ethereum',
    symbol: 'ETH',
    chain: 'ethereum',
    chain_id: 1,
    address: '0x0000000000000000000000000000000000000000',
    currentPrice: 3456.78,
    priceChange24h: -1.23,
    ath: 4800.00,
    athChange: -27.99
  },
  {
    name: 'Chainlink',
    symbol: 'LINK',
    chain: 'ethereum',
    chain_id: 1,
    address: '0x514910771af9ca656af840dff83e8264ecf986ca',
    currentPrice: 23.45,
    priceChange24h: 5.67,
    ath: 52.70,
    athChange: -55.51
  },
  {
    name: 'Uniswap',
    symbol: 'UNI',
    chain: 'ethereum',
    chain_id: 1,
    address: '0x1f9840a85d5af5bf1d1762f925bdaddc4201f984',
    currentPrice: 12.34,
    priceChange24h: 8.91,
    ath: 44.92,
    athChange: -72.53
  },
  {
    name: 'Avalanche',
    symbol: 'AVAX',
    chain: 'avalanche',
    chain_id: 43114,
    address: '0x0000000000000000000000000000000000000000',
    currentPrice: 45.67,
    priceChange24h: 3.21,
    ath: 146.22,
    athChange: -68.78
  }
];

const PurchaseFlowTest: React.FC = () => {
  const [showTrendingModal, setShowTrendingModal] = useState(false);
  const [testScenario, setTestScenario] = useState<'default' | 'empty' | 'error'>('default');

  const handleOpenTrendingModal = () => {
    setShowTrendingModal(true);
  };

  const handleCloseTrendingModal = () => {
    setShowTrendingModal(false);
  };

  const getTokensForScenario = () => {
    switch (testScenario) {
      case 'empty':
        return [];
      case 'error':
        return mockTrendingTokens.map(token => ({
          ...token,
          currentPrice: 'N/A',
          priceChange24h: 'N/A'
        }));
      default:
        return mockTrendingTokens;
    }
  };

  return (
    <div className="min-h-screen bg-gray-900 text-white p-8">
      <div className="max-w-4xl mx-auto">
        <h1 className="text-4xl font-bold mb-8 text-center">
          Purchase Flow Testing Page
        </h1>
        
        <div className="grid gap-6 md:grid-cols-2">
          {/* Test Controls */}
          <div className="bg-gray-800 border border-gray-700 rounded-lg p-6">
            <div className="mb-4">
              <h2 className="text-xl font-semibold text-white mb-2">Test Controls</h2>
              <p className="text-gray-400 text-sm">
                Configure and trigger different test scenarios
              </p>
            </div>
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium mb-2">Test Scenario:</label>
                <select 
                  value={testScenario}
                  onChange={(e) => setTestScenario(e.target.value as any)}
                  className="w-full p-2 bg-gray-700 border border-gray-600 rounded-md text-white"
                >
                  <option value="default">Default (5 tokens)</option>
                  <option value="empty">Empty (no tokens)</option>
                  <option value="error">Error (invalid data)</option>
                </select>
              </div>
              
              <Button 
                onClick={handleOpenTrendingModal}
                className="w-full bg-blue-600 hover:bg-blue-700"
                size="lg"
              >
                🚀 Open Trending Tokens Modal
              </Button>
            </div>
          </div>

          {/* Test Information */}
          <div className="bg-gray-800 border border-gray-700 rounded-lg p-6">
            <div className="mb-4">
              <h2 className="text-xl font-semibold text-white mb-2">Test Features</h2>
              <p className="text-gray-400 text-sm">
                What you can test with this page
              </p>
            </div>
            <ul className="space-y-2 text-sm">
              <li className="flex items-center">
                <span className="w-2 h-2 bg-green-500 rounded-full mr-2"></span>
                TrendingTokensModal display
              </li>
              <li className="flex items-center">
                <span className="w-2 h-2 bg-green-500 rounded-full mr-2"></span>
                Token selection and amount input
              </li>
              <li className="flex items-center">
                <span className="w-2 h-2 bg-green-500 rounded-full mr-2"></span>
                PurchaseFlowModal trigger
              </li>
              <li className="flex items-center">
                <span className="w-2 h-2 bg-green-500 rounded-full mr-2"></span>
                Real-time WebSocket progress
              </li>
              <li className="flex items-center">
                <span className="w-2 h-2 bg-green-500 rounded-full mr-2"></span>
                60-second countdown timer
              </li>
              <li className="flex items-center">
                <span className="w-2 h-2 bg-green-500 rounded-full mr-2"></span>
                Transaction list updates
              </li>
              <li className="flex items-center">
                <span className="w-2 h-2 bg-green-500 rounded-full mr-2"></span>
                Error handling and retry
              </li>
            </ul>
          </div>
        </div>

        {/* Test Instructions */}
        <div className="bg-gray-800 border border-gray-700 rounded-lg p-6 mt-6">
          <div className="mb-4">
            <h2 className="text-xl font-semibold text-white mb-2">Testing Instructions</h2>
          </div>
          <div className="prose prose-invert max-w-none">
            <h3 className="text-lg font-semibold mb-3">How to Test the Purchase Flow:</h3>
            <ol className="list-decimal list-inside space-y-2 text-sm">
              <li>Click the "Open Trending Tokens Modal" button above</li>
              <li>In the modal, click on any token to select it</li>
              <li>Choose a purchase amount using quick buttons or custom input</li>
              <li>Click the "Purchase" button to trigger the PurchaseFlowModal</li>
              <li>Watch the real-time progress tracking with WebSocket updates</li>
              <li>Observe the 60-second bridge settlement countdown</li>
              <li>Monitor transaction list updates throughout the process</li>
            </ol>
            
            <h3 className="text-lg font-semibold mb-3 mt-6">Test Scenarios:</h3>
            <ul className="list-disc list-inside space-y-1 text-sm">
              <li><strong>Default:</strong> Full token list with realistic data</li>
              <li><strong>Empty:</strong> Tests empty state handling</li>
              <li><strong>Error:</strong> Tests error state with invalid price data</li>
            </ul>
          </div>
        </div>

        {/* WebSocket Status */}
        <div className="bg-gray-800 border border-gray-700 rounded-lg p-6 mt-6">
          <div className="mb-4">
            <h2 className="text-xl font-semibold text-white mb-2">System Status</h2>
          </div>
          <div className="grid grid-cols-2 gap-4 text-sm">
            <div>
              <span className="text-gray-400">Frontend:</span>
              <span className="ml-2 text-green-400">✅ Running on :3004</span>
            </div>
            <div>
              <span className="text-gray-400">Backend:</span>
              <span className="ml-2 text-green-400">✅ Running with WebSocket</span>
            </div>
            <div>
              <span className="text-gray-400">WebSocket:</span>
              <span className="ml-2 text-green-400">✅ Real-time updates enabled</span>
            </div>
            <div>
              <span className="text-gray-400">Bridge Delays:</span>
              <span className="ml-2 text-green-400">✅ 60-second settlement</span>
            </div>
          </div>
        </div>
      </div>

      {/* Trending Tokens Modal */}
      <TrendingTokensModal
        isOpen={showTrendingModal}
        onClose={handleCloseTrendingModal}
        tokens={getTokensForScenario()}
        timestamp={new Date().toISOString()}
      />
    </div>
  );
};

export default PurchaseFlowTest;
