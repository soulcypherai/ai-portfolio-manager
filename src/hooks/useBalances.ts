import { useEffect, useState, useRef } from 'react';
import { useAuth } from '../contexts/AuthContext';
import API_CONFIG from '../config/api';

interface UserBalance {
  chainId: number;
  chainName: string;
  balance: string;
  formattedBalance: string;
}

interface BalanceData {
  userId?: string;
  userAddress?: string;
  balances: UserBalance[];
  totalBalance: number;
  totalRaw: string;
  timestamp: string;
}

interface UseBalancesReturn {
  balances: UserBalance[];
  totalBalance: number;
  loading: boolean;
  error: string | null;
  refetch: () => Promise<void>;
}

export const useBalances = (): UseBalancesReturn => {
  const { user, token } = useAuth();
  const [balances, setBalances] = useState<UserBalance[]>([]);
  const [totalBalance, setTotalBalance] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const isInitialMount = useRef(true);
  const lastFetchKey = useRef<string>('');

  const fetchBalances = async () => {
    if (!user || !token) {
      console.log('🚫 useBalances: No user or token, clearing balances');
      setBalances([]);
      setTotalBalance(0);
      return;
    }

    // Create a key to track this specific fetch
    const fetchKey = `${user.id}-${token.substring(0, 10)}`;
    
    // Prevent duplicate calls
    if (lastFetchKey.current === fetchKey && !isInitialMount.current) {
      console.log('🚫 useBalances: Duplicate call prevented for', fetchKey);
      return;
    }
    
    lastFetchKey.current = fetchKey;
    isInitialMount.current = false;

    console.log('🔄 useBalances: Fetching balances for user:', user.id);
    setLoading(true);
    setError(null);

    try {
      const response = await fetch(API_CONFIG.getApiEndpoint('balances'), {
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      });

      if (!response.ok) {
        throw new Error(`Failed to fetch balances: ${response.status}`);
      }

      const result = await response.json();
      
      if (!result.success) {
        throw new Error(result.error || 'Failed to fetch balances');
      }

      const data: BalanceData = result.data;
      console.log('✅ useBalances: Balance data received:', {
        totalBalance: data.totalBalance,
        balancesCount: data.balances?.length,
        balances: data.balances
      });
      
      // Transform backend balance format to match frontend interface
      const transformedBalances = (data.balances || []).map((balance: any) => ({
        chainId: balance.chainId,
        chainName: balance.chainName,
        balance: balance.raw || balance.balance, // Use raw value as string
        formattedBalance: `$${parseFloat(balance.balance || '0').toFixed(2)}` // Format for display
      }));
      
      setBalances(transformedBalances);
      const totalBalance = typeof data.totalBalance === 'number' 
        ? data.totalBalance 
        : parseFloat(data.totalBalance) || 0;
      setTotalBalance(totalBalance);
      console.log('✅ useBalances: Set totalBalance to:', totalBalance);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Unknown error occurred';
      setError(errorMessage);
      console.error('Error fetching balances:', err);
      
      // Set empty state on error
      setBalances([]);
      setTotalBalance(0);
    } finally {
      setLoading(false);
    }
  };

  const refetch = async () => {
    await fetchBalances();
  };

  // Fetch balances when user or token changes
  useEffect(() => {
    console.log('🔄 useBalances useEffect triggered:', { 
      userId: user?.id, 
      hasToken: !!token 
    });
    
    const timeoutId = setTimeout(() => {
      fetchBalances();
    }, 100); // Small delay to prevent rapid successive calls
    
    return () => clearTimeout(timeoutId);
  }, [user?.id, !!token]); // More specific dependencies

  return {
    balances,
    totalBalance,
    loading,
    error,
    refetch,
  };
};

export default useBalances;
