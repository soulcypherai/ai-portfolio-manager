import React, { useState, useEffect } from 'react';
import { X, TrendingUp, TrendingDown, BarChart3, Wallet, DollarSign, ChevronDown } from 'lucide-react';
import PurchaseFlowModal from './PurchaseFlow';
import { useAuth } from '../../contexts/AuthContext';
import useBalances from '../../hooks/useBalances';

// Helper function to safely format balance
const formatBalance = (balance: any): string => {
  const numBalance = typeof balance === 'number' ? balance : parseFloat(balance) || 0;
  return numBalance.toFixed(2);
};

interface TrendingToken {
  name: string;
  symbol: string;
  chain: string;
  chain_id?: number;
  address?: string;
  currentPrice: number | string;
  priceChange24h: number | string;
  ath: number | string;
  athChange: number | string;
}

interface UserBalance {
  chainId: number;
  chainName: string;
  balance: string;
  formattedBalance: string;
}

interface TrendingTokensModalProps {
  isOpen: boolean;
  onClose: () => void;
  tokens: TrendingToken[];
  timestamp: string;
  userAddress?: string;
  userBalances?: UserBalance[];
  totalUSDCBalance?: number;
  onPurchaseToken?: (token: TrendingToken, amount: number) => void;
}

const QUICK_AMOUNTS = [10, 25, 50, 100];

export const TrendingTokensModal: React.FC<TrendingTokensModalProps> = ({
  isOpen,
  onClose,
  tokens,
  timestamp,
  userAddress: propUserAddress,
  userBalances: propUserBalances = [],
  totalUSDCBalance: propTotalUSDCBalance = 0,
  onPurchaseToken: _onPurchaseToken // Keep for backwards compatibility but don't use
}) => {
  // Use real authentication and balance data
  const { user, isAuthenticated } = useAuth();
  const { balances: fetchedBalances, totalBalance: fetchedTotalBalance } = useBalances();
  
  // Use fetched data if available, fallback to props for backward compatibility
  const userBalances = isAuthenticated ? fetchedBalances : propUserBalances;
  const rawTotalBalance = isAuthenticated ? (fetchedTotalBalance ?? 0) : propTotalUSDCBalance;
  const totalUSDCBalance = typeof rawTotalBalance === 'number' ? rawTotalBalance : (parseFloat(rawTotalBalance) || 0);
  const userAddress = isAuthenticated ? user?.wallet_address : propUserAddress;
  
  // Debug log for balance dropdown
  console.log('🔍 TrendingTokensModal userBalances:', { 
    isAuthenticated, 
    fetchedBalances: fetchedBalances?.length, 
    userBalances: userBalances?.length, 
    balancesData: userBalances 
  });
  const [sortedTokens, setSortedTokens] = useState<TrendingToken[]>([]);
  const [selectedToken, setSelectedToken] = useState<TrendingToken | null>(null);
  const [customAmount, setCustomAmount] = useState<string>('');
  const [showBalanceDetails, setShowBalanceDetails] = useState(false);
  const [showPurchaseFlow, setShowPurchaseFlow] = useState(false);
  const [purchaseData, setPurchaseData] = useState<{
    token: TrendingToken;
    amount: string;
    balance: any[];
  } | null>(null);

  useEffect(() => {
    // Sort by 24h percentage change descending
    const sorted = [...tokens].sort((a, b) => {
      const aChange = typeof a.priceChange24h === 'string' ? parseFloat(a.priceChange24h) : a.priceChange24h;
      const bChange = typeof b.priceChange24h === 'string' ? parseFloat(b.priceChange24h) : b.priceChange24h;
      return (bChange || 0) - (aChange || 0);
    });
    setSortedTokens(sorted.slice(0, 10)); // Show max 10 tokens
  }, [tokens]);

  // Auto-close after 60 seconds (extended for purchase functionality)
  useEffect(() => {
    if (isOpen && !selectedToken) {
      const timer = setTimeout(() => {
        onClose();
      }, 60000);
      
      return () => clearTimeout(timer);
    }
  }, [isOpen, onClose, selectedToken]);

  const handlePurchase = (token: TrendingToken, amount: number) => {
    // Open the purchase flow modal instead of calling onPurchaseToken
    setPurchaseData({
      token,
      amount: amount.toString(),
      balance: userBalances,
    });
    setShowPurchaseFlow(true);
  };

  const handleQuickAmountClick = (amount: number) => {
    if (selectedToken) {
      handlePurchase(selectedToken, amount);
    }
  };

  const handleCustomAmountSubmit = () => {
    if (selectedToken && customAmount) {
      const amount = parseFloat(customAmount);
      if (amount > 0) {
        handlePurchase(selectedToken, amount);
        setCustomAmount('');
      }
    }
  };

  if (!isOpen) return null;

  const formatPrice = (price: number | string) => {
    const numPrice = typeof price === 'string' ? parseFloat(price) : price;
    if (!numPrice && numPrice !== 0) return 'N/A';
    if (isNaN(numPrice)) return 'N/A';
    if (numPrice < 0.01) return `$${numPrice.toFixed(6)}`;
    if (numPrice < 1) return `$${numPrice.toFixed(4)}`;
    return `$${numPrice.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  };

  const formatPercentage = (percentage: number | string) => {
    const numPercentage = typeof percentage === 'string' ? parseFloat(percentage) : percentage;
    if (!numPercentage && numPercentage !== 0) return 'N/A';
    if (isNaN(numPercentage)) return 'N/A';
    return `${numPercentage > 0 ? '+' : ''}${numPercentage.toFixed(2)}%`;
  };

  const toNumber = (value: number | string): number => {
    return typeof value === 'string' ? parseFloat(value) || 0 : value || 0;
  };

  const getChainColor = (chain: string) => {
    const colors: Record<string, string> = {
      'Ethereum': 'bg-blue-100 text-blue-800',
      'Avalanche': 'bg-red-100 text-red-800',
      'Arbitrum': 'bg-blue-100 text-blue-700',
      'Optimism': 'bg-red-100 text-red-700',
      'Base': 'bg-purple-100 text-purple-800'
    };
    return colors[chain] || 'bg-gray-100 text-gray-800';
  };

  const formatTimestamp = (timestamp: string) => {
    try {
      return new Date(timestamp).toLocaleTimeString();
    } catch {
      return 'Unknown';
    }
  };

  return (
    <div className="fixed top-4 right-4 z-30 max-w-sm w-80">
      {/* Modal */}
      <div className="bg-white rounded-xl shadow-2xl overflow-hidden animate-slide-in-right border border-gray-200 backdrop-blur-sm">
        {/* Header */}
        <div className="bg-gradient-to-r from-blue-600 to-purple-600 text-white p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <TrendingUp className="w-6 h-6" />
              <h2 className="text-xl font-semibold">
                {selectedToken ? `Buy ${selectedToken.symbol}` : 'Trending Tokens'}
              </h2>
            </div>
            <button
              onClick={() => {
                setSelectedToken(null);
                setCustomAmount('');
                onClose();
              }}
              className="text-white hover:text-gray-200 transition-colors p-1 rounded-full hover:bg-white/10"
            >
              <X className="w-6 h-6" />
            </button>
          </div>
          {!selectedToken && (
            <>
              <p className="text-sm text-blue-100 mt-1">
                Last updated: {formatTimestamp(timestamp)} • Auto-closing in 60s
              </p>
              <div className="mt-2 w-full bg-blue-400/30 rounded-full h-1">
                <div className="bg-blue-200 h-1 rounded-full animate-[shrink_60s_linear_forwards]" style={{width: '100%'}}></div>
              </div>
            </>
          )}

          {/* Balance Display */}
          {isAuthenticated ? (
            <div className="mt-3 bg-white/10 rounded-lg p-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center space-x-2">
                  <Wallet className="w-4 h-4" />
                  <span className="text-sm font-medium">Total USDC Balance</span>
                </div>
                <button
                  onClick={() => setShowBalanceDetails(!showBalanceDetails)}
                  className="text-blue-100 hover:text-white transition-colors"
                >
                  <ChevronDown className={`w-4 h-4 transition-transform ${showBalanceDetails ? 'rotate-180' : ''}`} />
                </button>
              </div>
              <p className="text-lg font-bold mt-1">${formatBalance(totalUSDCBalance)}</p>
              
              {/* Balance Details */}
              {showBalanceDetails && (
                <div className="mt-2 space-y-1">
                  {userBalances && userBalances.length > 0 ? (
                    userBalances.map((balance) => (
                      <div key={balance.chainId} className="flex justify-between text-xs">
                        <span className="text-blue-100">{balance.chainName}</span>
                        <span className="text-white font-medium">{balance.formattedBalance}</span>
                      </div>
                    ))
                  ) : (
                    <div className="text-xs text-blue-200">Loading chain balances...</div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="mt-3 bg-yellow-500/20 border border-yellow-400 rounded-lg p-3">
              <div className="flex items-center space-x-2 text-yellow-100">
                <Wallet className="w-4 h-4" />
                <span className="text-sm font-medium">Connect wallet to see balance and purchase tokens</span>
              </div>
            </div>
          )}
        </div>

        {/* Content */}
        {selectedToken ? (
          /* Purchase Interface */
          <div className="p-4">
            <div className="bg-gray-50 rounded-lg p-4 mb-4">
              <div className="flex items-center space-x-3 mb-3">
                <div className="bg-gray-200 rounded-full w-12 h-12 flex items-center justify-center">
                  <span className="text-lg font-bold text-gray-600">
                    {selectedToken.symbol.charAt(0)}
                  </span>
                </div>
                <div>
                  <h3 className="font-semibold text-gray-900">{selectedToken.name}</h3>
                  <p className="text-sm text-gray-500">{selectedToken.symbol} • {selectedToken.chain}</p>
                </div>
              </div>
              <div className="text-center">
                <p className="text-2xl font-bold text-gray-900">
                  {formatPrice(selectedToken.currentPrice)}
                </p>
                <div className="flex items-center justify-center space-x-1 mt-1">
                  {toNumber(selectedToken.priceChange24h) > 0 ? (
                    <TrendingUp className="w-4 h-4 text-green-500" />
                  ) : (
                    <TrendingDown className="w-4 h-4 text-red-500" />
                  )}
                  <span className={`font-medium ${
                    toNumber(selectedToken.priceChange24h) > 0 ? 'text-green-600' : 'text-red-600'
                  }`}>
                    {formatPercentage(selectedToken.priceChange24h)} (24h)
                  </span>
                </div>
              </div>
            </div>

            {/* Quick Amount Buttons */}
            <div className="mb-4">
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Quick Purchase Amounts
              </label>
              <div className="grid grid-cols-2 gap-2">
                {QUICK_AMOUNTS.map((amount) => (
                  <button
                    key={amount}
                    onClick={() => handleQuickAmountClick(amount)}
                    disabled={totalUSDCBalance < amount}
                    className={`py-2 px-4 rounded-lg font-medium transition-colors ${
                      totalUSDCBalance >= amount
                        ? 'bg-blue-600 text-white hover:bg-blue-700'
                        : 'bg-gray-200 text-gray-400 cursor-not-allowed'
                    }`}
                  >
                    ${amount}
                  </button>
                ))}
              </div>
            </div>

            {/* Custom Amount Input */}
            <div className="mb-4">
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Custom Amount
              </label>
              <div className="flex space-x-2">
                <div className="relative flex-1">
                  <DollarSign className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-gray-400" />
                  <input
                    type="number"
                    value={customAmount}
                    onChange={(e) => setCustomAmount(e.target.value)}
                    placeholder="Enter amount"
                    min="0"
                    step="0.01"
                    className="w-full pl-10 pr-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                  />
                </div>
                <button
                  onClick={handleCustomAmountSubmit}
                  disabled={!customAmount || parseFloat(customAmount) <= 0 || parseFloat(customAmount) > totalUSDCBalance}
                  className="px-4 py-2 bg-blue-600 text-white rounded-lg font-medium hover:bg-blue-700 disabled:bg-gray-300 disabled:cursor-not-allowed transition-colors"
                >
                  Buy
                </button>
              </div>
            </div>

            {/* Balance Warning */}
            {totalUSDCBalance === 0 && (
              <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-3 mb-4">
                <p className="text-sm text-yellow-800">
                  <strong>No USDC balance detected.</strong> You need USDC to purchase tokens. 
                  Please deposit USDC to your wallet first.
                </p>
              </div>
            )}

            {/* Back Button */}
            <button
              onClick={() => setSelectedToken(null)}
              className="w-full py-2 px-4 border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50 transition-colors"
            >
              Back to Trending Tokens
            </button>
          </div>
        ) : (
          /* Token List */
          <div className="max-h-96 overflow-y-auto p-4">
            {sortedTokens.length === 0 ? (
              <div className="text-center text-gray-500 py-8">
                <BarChart3 className="w-16 h-16 mx-auto mb-4 opacity-50" />
                <p>No trending tokens data available</p>
              </div>
            ) : (
              <div className="space-y-3">
                {sortedTokens.map((token, index) => (
                  <div
                    key={`${token.symbol}-${token.chain}`}
                    className="bg-white border border-gray-200 rounded-lg p-4 shadow-sm cursor-default"
                  >
                    {/* Token Header */}
                    <div className="flex items-center justify-between mb-3">
                      <div className="flex items-center space-x-3">
                        <div className="bg-gray-100 rounded-full w-10 h-10 flex items-center justify-center">
                          <span className="text-sm font-semibold text-gray-600">
                            #{index + 1}
                          </span>
                        </div>
                        <div className="flex-1 min-w-0">
                          <h3 className="font-semibold text-gray-900 truncate">{token.name}</h3>
                          <p className="text-sm text-gray-500 truncate">{token.symbol}</p>
                        </div>
                      </div>
                      <span className={`px-2 py-1 rounded-full text-xs font-medium ${getChainColor(token.chain)} flex-shrink-0`}>
                        {token.chain}
                      </span>
                    </div>

                    {/* Price and Change */}
                    <div className="grid grid-cols-2 gap-4 mb-3">
                      <div>
                        <p className="text-xs text-gray-500 mb-1">Current Price</p>
                        <p className="font-semibold text-gray-900 truncate">
                          {formatPrice(token.currentPrice)}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs text-gray-500 mb-1">24h Change</p>
                        <div className="flex items-center space-x-1">
                          {toNumber(token.priceChange24h) > 0 ? (
                            <TrendingUp className="w-4 h-4 text-green-500 flex-shrink-0" />
                          ) : (
                            <TrendingDown className="w-4 h-4 text-red-500 flex-shrink-0" />
                          )}
                          <span className={`font-semibold truncate ${
                            toNumber(token.priceChange24h) > 0 ? 'text-green-600' : 'text-red-600'
                          }`}>
                            {formatPercentage(token.priceChange24h)}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* ATH Information */}
                    <div className="pt-3 border-t border-gray-100 mb-3">
                      <div className="grid grid-cols-2 gap-4">
                        <div>
                          <p className="text-xs text-gray-500 mb-1">All-Time High</p>
                          <p className="text-sm font-medium text-gray-700 truncate">
                            {formatPrice(token.ath)}
                          </p>
                        </div>
                        <div>
                          <p className="text-xs text-gray-500 mb-1">From ATH</p>
                          <p className={`text-sm font-medium truncate ${
                            toNumber(token.athChange) > -50 ? 'text-orange-600' : 'text-red-600'
                          }`}>
                            {formatPercentage(token.athChange)}
                          </p>
                        </div>
                      </div>
                    </div>

                    {/* Purchase Button - Temporarily Hidden
                    {isAuthenticated ? (
                      <button
                        onClick={(e) => {
                          e.stopPropagation(); // Prevent card click event
                          setSelectedToken(token);
                        }}
                        disabled={totalUSDCBalance === 0}
                        className={`w-full py-2 px-4 rounded-lg font-medium transition-colors flex items-center justify-center space-x-2 ${
                          totalUSDCBalance > 0
                            ? 'bg-blue-600 text-white hover:bg-blue-700'
                            : 'bg-gray-200 text-gray-400 cursor-not-allowed'
                        }`}
                      >
                        <ShoppingCart className="w-4 h-4" />
                        <span>Buy with USDC</span>
                      </button>
                    ) : (
                      <div className="w-full py-2 px-4 rounded-lg bg-yellow-500/20 border border-yellow-400 text-yellow-200 text-center text-sm font-medium">
                        Connect wallet to purchase
                      </div>
                    )}
                    */}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Footer */}
        {!selectedToken && (
          <div className="bg-gray-50 p-4 text-center border-t border-gray-200">
            <p className="text-xs text-gray-500">
              Data from CoinGecko • Updates every 24 hours
            </p>
            {isAuthenticated ? (
              <p className="text-xs text-gray-400 mt-1">
                Connected: {userAddress?.slice(0, 6)}...{userAddress?.slice(-4)}
              </p>
            ) : (
              <p className="text-xs text-yellow-600 mt-1">
                Not connected - Connect wallet to purchase tokens
              </p>
            )}
          </div>
        )}
      </div>

      {/* Purchase Flow Modal */}
      {purchaseData && (
        <PurchaseFlowModal
          isOpen={showPurchaseFlow}
          onClose={() => {
            setShowPurchaseFlow(false);
            setPurchaseData(null);
          }}
          tokenData={purchaseData.token}
          amount={purchaseData.amount}
          balance={purchaseData.balance}
        />
      )}
    </div>
  );
};
