import { useEffect, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import API_CONFIG from '../config/api';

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
  // Additional backend fields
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
  // Full transaction data as stored in database
  rawData?: any;
}

interface TransactionHistoryResponse {
  userId: string;
  userAddress: string;
  transactions: Transaction[];
  pagination: {
    limit: number;
    offset: number;
    total: number;
  };
  filters: {
    status?: string;
    chainId?: number;
  };
  timestamp: string;
}

interface UseTransactionHistoryReturn {
  transactions: Transaction[];
  loading: boolean;
  error: string | null;
  pagination: {
    currentPage: number;
    totalPages: number;
    totalItems: number;
    itemsPerPage: number;
  };
  refetch: () => Promise<void>;
  nextPage: () => void;
  prevPage: () => void;
  setPage: (page: number) => void;
}

export const useTransactionHistory = (itemsPerPage: number = 5): UseTransactionHistoryReturn => {
  const { user, token } = useAuth();
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [totalItems, setTotalItems] = useState<number>(0);

  const fetchTransactions = async (page: number = currentPage) => {
    if (!user || !token) {
      setTransactions([]);
      setTotalItems(0);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const offset = (page - 1) * itemsPerPage;
      const response = await fetch(
        `${API_CONFIG.getApiEndpoint('balances/transactions')}?limit=${itemsPerPage}&offset=${offset}`,
        {
          headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
        }
      );

      if (!response.ok) {
        throw new Error(`Failed to fetch transactions: ${response.status}`);
      }

      const result = await response.json();
      
      if (!result.success) {
        throw new Error(result.error || 'Failed to fetch transactions');
      }

      const data: TransactionHistoryResponse = result.data;
      
      // Transform transactions to include parsed data
      const transformedTransactions = data.transactions.map(tx => ({
        ...tx,
        rawData: tx // Store the full transaction object
      }));

      setTransactions(transformedTransactions);
      setTotalItems(data.pagination.total);
      setCurrentPage(page);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Unknown error occurred';
      setError(errorMessage);
      console.error('Error fetching transaction history:', err);
      
      // Set empty state on error
      setTransactions([]);
      setTotalItems(0);
    } finally {
      setLoading(false);
    }
  };

  const totalPages = Math.ceil(totalItems / itemsPerPage);

  const nextPage = () => {
    if (currentPage < totalPages) {
      const newPage = currentPage + 1;
      setCurrentPage(newPage);
      fetchTransactions(newPage);
    }
  };

  const prevPage = () => {
    if (currentPage > 1) {
      const newPage = currentPage - 1;
      setCurrentPage(newPage);
      fetchTransactions(newPage);
    }
  };

  const setPage = (page: number) => {
    if (page >= 1 && page <= totalPages && page !== currentPage) {
      setCurrentPage(page);
      fetchTransactions(page);
    }
  };

  const refetch = async () => {
    await fetchTransactions(currentPage);
  };

  // Fetch transactions when user, token, or itemsPerPage changes
  useEffect(() => {
    fetchTransactions(1);
  }, [user?.id, token, itemsPerPage]);

  return {
    transactions,
    loading,
    error,
    pagination: {
      currentPage,
      totalPages,
      totalItems,
      itemsPerPage,
    },
    refetch,
    nextPage,
    prevPage,
    setPage,
  };
};
