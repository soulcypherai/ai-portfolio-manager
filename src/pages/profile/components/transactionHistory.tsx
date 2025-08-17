import React, { useState } from 'react';
import { ChevronDown, ChevronRight, ChevronLeft, Clock, CheckCircle, XCircle, RefreshCw } from 'lucide-react';
import { useTransactionHistory } from '@/hooks/useTransactionHistory';

interface Transaction {
  id: string;
  transactionType?: 'bridge' | 'swap' | 'approval' | 'deposit' | 'withdrawal' | string;
  status?: 'pending' | 'completed' | 'failed' | string;
  hash?: string;
  chainId?: number;
  chainName?: string;
  blockExplorerUrl?: string;
  amount?: string;
  tokenSymbol?: string;
  tokenName?: string;
  timestamp?: string;
  createdAt: string;
  updatedAt: string;
  errorMessage?: string;
  rawData?: any;
  // Additional fields from backend
  userAddress?: string;
  tokenAddress?: string;
  tokenChainId?: number;
  inputAmount?: string;
  outputAmount?: string;
  sourceChainId?: number;
  destinationChainId?: number;
  sourceTxHash?: string;
  bridgeTxHash?: string;
  destinationTxHash?: string;
  initiatedAt?: string;
  completedAt?: string;
  bridgeFee?: string;
  swapFee?: string;
  gasFee?: string;
  totalFee?: string;
  quoteData?: any;
}

const TransactionHistory: React.FC = () => {
  const [expandedRows, setExpandedRows] = useState<Set<string>>(new Set());
  const { 
    transactions, 
    loading, 
    error, 
    pagination, 
    nextPage, 
    prevPage, 
    refetch 
  } = useTransactionHistory(5);

  const toggleExpanded = (transactionId: string) => {
    const newExpanded = new Set(expandedRows);
    if (newExpanded.has(transactionId)) {
      newExpanded.delete(transactionId);
    } else {
      newExpanded.add(transactionId);
    }
    setExpandedRows(newExpanded);
  };

  const getStatusIcon = (status: string | undefined | null) => {
    switch (status) {
      case 'completed':
        return <CheckCircle className="w-4 h-4 text-green-500" />;
      case 'failed':
        return <XCircle className="w-4 h-4 text-red-500" />;
      case 'pending':
        return <Clock className="w-4 h-4 text-yellow-500" />;
      default:
        return <Clock className="w-4 h-4 text-gray-400" />;
    }
  };

  const getStatusColor = (status: string | undefined | null) => {
    switch (status) {
      case 'completed':
        return 'text-green-400 bg-green-900/20 border border-green-800';
      case 'failed':
        return 'text-red-400 bg-red-900/20 border border-red-800';
      case 'pending':
        return 'text-yellow-400 bg-yellow-900/20 border border-yellow-800';
      default:
        return 'text-secondary bg-gray-800 border border-gray-700';
    }
  };

  const formatDate = (timestamp: string | undefined | null) => {
    if (!timestamp) return 'Unknown date';
    return new Date(timestamp).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const capitalizeFirst = (str: string | undefined | null) => {
    if (!str) return 'Unknown';
    return str.charAt(0).toUpperCase() + str.slice(1);
  };

  if (loading && transactions.length === 0) {
    return (
      <div className="bg-bg-foreground rounded-xl border border-gray-800 p-6">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-semibold text-primary">Transaction History</h3>
          <RefreshCw className="w-4 h-4 animate-spin text-secondary" />
        </div>
        <div className="space-y-3">
          {[...Array(3)].map((_, i) => (
            <div key={i} className="animate-pulse">
              <div className="h-16 bg-gray-700 rounded-lg"></div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="bg-bg-foreground rounded-xl border border-gray-800">
      <div className="flex items-center justify-between p-4 border-b border-gray-800">
        <h3 className="text-lg font-semibold text-primary">Transaction History</h3>
        <button
          onClick={refetch}
          disabled={loading}
          className="p-2 hover:bg-gray-700 rounded-lg transition-colors disabled:opacity-50"
        >
          <RefreshCw className={`w-4 h-4 text-secondary ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {error && (
        <div className="p-4 bg-red-900/20 border-b border-gray-800">
          <p className="text-sm text-red-400">Error loading transactions: {error}</p>
        </div>
      )}

      {transactions.length === 0 && !loading ? (
        <div className="p-6 text-center">
          <p className="text-gray-500">No transactions found</p>
        </div>
      ) : (
        <div className="divide-y divide-gray-100">
        {transactions.map((transaction: Transaction) => (
          <div key={transaction.id} className="hover:bg-gray-800/50 transition-colors">
            {/* Main Row */}
            <div className="p-4 flex items-center justify-between">
              <div className="flex items-center space-x-3 flex-1">
                {/* Expand/Collapse Button */}
                <button
                  onClick={() => toggleExpanded(transaction.id)}
                  className="p-1 hover:bg-gray-700 rounded transition-colors"
                >
                  {expandedRows.has(transaction.id) ? (
                    <ChevronDown className="w-4 h-4 text-secondary" />
                  ) : (
                    <ChevronRight className="w-4 h-4 text-secondary" />
                  )}
                </button>

                {/* Status Icon */}
                <div className="flex-shrink-0">
                  {getStatusIcon(transaction.status)}
                </div>

                {/* Transaction Details */}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center space-x-2">
                    <span className="font-medium text-primary">
                      {capitalizeFirst(transaction.transactionType)}
                    </span>
                    {transaction.tokenName && (
                      <span className="text-sm text-secondary">
                        {transaction.tokenName} ({transaction.tokenSymbol})
                      </span>
                    )}
                  </div>
                  <div className="flex items-center space-x-4 mt-1">
                    <span className="text-sm text-secondary">
                      {formatDate(transaction.timestamp || transaction.createdAt)}
                    </span>
                    {/* Input/Output Amounts */}
                    {transaction.inputAmount && (
                      <div className="flex items-center space-x-2">
                        <span className="text-sm text-red-400">
                          -{parseFloat(transaction.inputAmount).toFixed(4)} USDC
                        </span>
                        {transaction.outputAmount && (
                          <>
                            <span className="text-xs text-secondary">→</span>
                            <span className="text-sm text-green-400">
                              +{parseFloat(transaction.outputAmount).toFixed(4)} {transaction.tokenSymbol || 'Unknown'}
                            </span>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Status Badge */}
              <div className="flex-shrink-0">
                <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${getStatusColor(transaction.status)}`}>
                  {capitalizeFirst(transaction.status)}
                </span>
              </div>
            </div>
            
            {/* Expanded View */}
            {expandedRows.has(transaction.id) && (
              <div className="px-4 pb-4 border-t border-gray-800 bg-gray-900/20">
                <div className="mt-4">
                  <h4 className="text-sm font-medium text-primary mb-2">Full Transaction Data:</h4>
                  <div className="bg-gray-900 rounded-lg p-4 overflow-auto border border-gray-800">
                    <pre className="text-xs text-accent whitespace-pre-wrap">
                      {JSON.stringify(transaction.rawData || transaction, null, 2)}
                    </pre>
                  </div>
                </div>
              </div>
            )}
            </div>
          ))}
        </div>
      )}

      {/* Pagination */}
      {pagination.totalPages > 1 && (
        <div className="px-4 py-3 border-t border-gray-800 flex items-center justify-between">
          <div className="text-sm text-secondary">
            Showing {((pagination.currentPage - 1) * pagination.itemsPerPage) + 1} to{' '}
            {Math.min(pagination.currentPage * pagination.itemsPerPage, pagination.totalItems)} of{' '}
            {pagination.totalItems} transactions
          </div>
          <div className="flex items-center space-x-2">
            <button
              onClick={prevPage}
              disabled={pagination.currentPage <= 1}
              className="p-2 rounded-lg border border-gray-700 hover:bg-gray-700 disabled:opacity-50 disabled:cursor-not-allowed text-secondary"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="text-sm text-primary">
              Page {pagination.currentPage} of {pagination.totalPages}
            </span>
            <button
              onClick={nextPage}
              disabled={pagination.currentPage >= pagination.totalPages}
              className="p-2 rounded-lg border border-gray-700 hover:bg-gray-700 disabled:opacity-50 disabled:cursor-not-allowed text-secondary"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default TransactionHistory;
