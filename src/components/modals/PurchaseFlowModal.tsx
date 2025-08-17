import { useEffect, useRef, useState } from "react";

import {
  AlertCircle,
  ArrowRight,
  CheckCircle,
  Clock,
  ExternalLink,
  Loader,
  RefreshCw,
  X,
} from "lucide-react";
import { Socket, io } from "socket.io-client";

import { useAuth } from "../../contexts/AuthContext";
import { Button } from "../ui/button";
import API_CONFIG from '../../config/api';

interface PurchaseFlowModalProps {
  isOpen: boolean;
  onClose: () => void;
  tokenData: any;
  amount: string;
  balance: any;
}

export enum PurchaseStep {
  CHECKING_BALANCE = "checking_balance",
  PREPARING_QUOTE = "preparing_quote",
  BRIDGING_USDC = "bridging_usdc",
  WAITING_SETTLEMENT = "waiting_settlement",
  SWAPPING_TOKEN = "swapping_token",
  COMPLETED = "completed",
  FAILED = "failed",
}

export interface TransactionStatus {
  id: string;
  type: "bridge" | "swap" | "approval";
  status: "pending" | "completed" | "failed";
  hash?: string;
  chainId?: number;
  chainName?: string;
  blockExplorerUrl?: string;
  amount?: string;
  tokenSymbol?: string;
  timestamp?: Date;
  errorMessage?: string;
}

export interface PurchaseProgress {
  currentStep: PurchaseStep;
  stepData: {
    [PurchaseStep.CHECKING_BALANCE]: {
      availableBalance?: string;
      requiredBalance?: string;
      isMultiChain?: boolean;
    };
    [PurchaseStep.PREPARING_QUOTE]: {
      sourceChainId?: number;
      sourceChainName?: string;
      bridgeRequired?: boolean;
      estimatedGas?: string;
      slippage?: string;
    };
    [PurchaseStep.BRIDGING_USDC]: {
      fromChain?: string;
      toChain?: string;
      amount?: string;
      bridgeProvider?: string;
      estimatedTime?: string;
    };
    [PurchaseStep.WAITING_SETTLEMENT]: {
      timeRemaining?: number;
      totalWaitTime?: number;
    };
    [PurchaseStep.SWAPPING_TOKEN]: {
      tokenSymbol?: string;
      expectedAmount?: string;
      swapProvider?: string;
    };
    [PurchaseStep.COMPLETED]: {
      finalAmount?: string;
      totalCost?: string;
      transactionHash?: string;
      blockExplorerUrl?: string;
    };
    [PurchaseStep.FAILED]: {
      errorMessage?: string;
      failedStep?: PurchaseStep;
      retryable?: boolean;
    };
  };
  transactions: TransactionStatus[];
}

export default function PurchaseFlowModal({
  isOpen,
  onClose,
  tokenData,
  amount,
  balance: _balance,
}: PurchaseFlowModalProps) {
  const { user } = useAuth();
  const socketRef = useRef<Socket | null>(null);

  const [progress, setProgress] = useState<PurchaseProgress>({
    currentStep: PurchaseStep.CHECKING_BALANCE,
    stepData: {
      [PurchaseStep.CHECKING_BALANCE]: {},
      [PurchaseStep.PREPARING_QUOTE]: {},
      [PurchaseStep.BRIDGING_USDC]: {},
      [PurchaseStep.WAITING_SETTLEMENT]: {},
      [PurchaseStep.SWAPPING_TOKEN]: {},
      [PurchaseStep.COMPLETED]: {},
      [PurchaseStep.FAILED]: {},
    },
    transactions: [],
  });

  const [countdownTimer, setCountdownTimer] = useState<number>(0);
  const [isPurchasing, setIsPurchasing] = useState(false);

  // WebSocket connection setup
  useEffect(() => {
    if (!isOpen || !user?.id) return;

    const socket = io(
      `${API_CONFIG.getServerUrl()}/balance`,
      {
        auth: {
          token:
            (user as any)?.access_token || localStorage.getItem("access_token"),
        },
        transports: ["websocket", "polling"],
      },
    );

    socketRef.current = socket;

    console.log('🔌 PurchaseFlow: Connecting to WebSocket', {
      url: `${API_CONFIG.getServerUrl()}/balance`,
      userId: user?.id,
      hasToken: !!(user as any)?.access_token || !!localStorage.getItem("access_token")
    });

    socket.on('connect', () => {
      console.log('✅ PurchaseFlow: WebSocket connected');
    });

    socket.on('disconnect', () => {
      console.log('❌ PurchaseFlow: WebSocket disconnected');
    });

    socket.on('connect_error', (error) => {
      console.error('❌ PurchaseFlow: WebSocket connection error:', error);
    });

    // Listen for purchase progress updates
    socket.on("purchase-progress", (data: PurchaseProgress) => {
      console.log('📊 PurchaseFlow: Progress update received:', data);
      setProgress(data);

      // Handle settlement countdown
      if (data.currentStep === PurchaseStep.WAITING_SETTLEMENT) {
        const timeRemaining =
          data.stepData[PurchaseStep.WAITING_SETTLEMENT].timeRemaining;
        if (timeRemaining) {
          setCountdownTimer(timeRemaining);
        }
      }
    });

    // Listen for transaction updates
    socket.on("transaction-update", (transaction: TransactionStatus) => {
      setProgress((prev) => ({
        ...prev,
        transactions: prev.transactions
          .map((tx) =>
            tx.id === transaction.id ? { ...tx, ...transaction } : tx,
          )
          .concat(
            prev.transactions.find((tx) => tx.id === transaction.id)
              ? []
              : [transaction],
          ),
      }));
    });

    // Listen for purchase completion
    socket.on("purchase-completed", (data: any) => {
      console.log('✅ PurchaseFlow: Purchase completed', data);
      setProgress((prev) => ({
        ...prev,
        currentStep: PurchaseStep.COMPLETED,
        stepData: {
          ...prev.stepData,
          [PurchaseStep.COMPLETED]: data,
        },
      }));
      setIsPurchasing(false);
    });

    // Listen for purchase failures
    socket.on("purchase-failed", (data: any) => {
      console.error('❌ PurchaseFlow: Purchase failed', data);
      setProgress((prev) => ({
        ...prev,
        currentStep: PurchaseStep.FAILED,
        stepData: {
          ...prev.stepData,
          [PurchaseStep.FAILED]: {
            errorMessage: data.errorMessage || 'Unknown error occurred',
            retryable: data.retryable !== false,
            failedStep: data.failedStep
          },
        },
      }));
      setIsPurchasing(false);
    });

    // Listen for purchase failure
    socket.on("purchase-failed", (data: any) => {
      setProgress((prev) => ({
        ...prev,
        currentStep: PurchaseStep.FAILED,
        stepData: {
          ...prev.stepData,
          [PurchaseStep.FAILED]: data,
        },
      }));
      setIsPurchasing(false);
    });

    socket.on("connect", () => {
      console.log("Connected to balance namespace for purchase flow");
    });

    socket.on("disconnect", () => {
      console.log("Disconnected from balance namespace");
    });

    return () => {
      socket.disconnect();
    };
  }, [isOpen, user]);

  // Countdown timer for settlement wait
  useEffect(() => {
    let interval: NodeJS.Timeout;

    if (
      countdownTimer > 0 &&
      progress.currentStep === PurchaseStep.WAITING_SETTLEMENT
    ) {
      interval = setInterval(() => {
        setCountdownTimer((prev) => {
          if (prev <= 1) {
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
    }

    return () => {
      if (interval) clearInterval(interval);
    };
  }, [countdownTimer, progress.currentStep]);

  const handleStartPurchase = async () => {
    if (!socketRef.current || !tokenData || !amount || isPurchasing) {
      console.log('❌ PurchaseFlow: Cannot start purchase', {
        hasSocket: !!socketRef.current,
        hasTokenData: !!tokenData,
        hasAmount: !!amount,
        isPurchasing
      });
      return;
    }

    // Validate required token data
    const tokenAddress = tokenData.address;
    const chainId = tokenData.chain_id || tokenData.chainId;
    
    if (!tokenAddress || !chainId) {
      console.error('❌ PurchaseFlow: Missing required token data', {
        address: tokenAddress,
        chainId: chainId,
        tokenData
      });
      
      setProgress({
        currentStep: PurchaseStep.FAILED,
        stepData: {
          [PurchaseStep.CHECKING_BALANCE]: {},
          [PurchaseStep.PREPARING_QUOTE]: {},
          [PurchaseStep.BRIDGING_USDC]: {},
          [PurchaseStep.WAITING_SETTLEMENT]: {},
          [PurchaseStep.SWAPPING_TOKEN]: {},
          [PurchaseStep.COMPLETED]: {},
          [PurchaseStep.FAILED]: {
            errorMessage: 'Token address or chain ID missing',
            retryable: false
          },
        },
        transactions: [],
      });
      return;
    }

    console.log('🚀 PurchaseFlow: Starting purchase', {
      tokenData,
      amount,
      userAddress: (user as any)?.wallet_address,
      tokenAddress,
      chainId
    });

    setIsPurchasing(true);
    setProgress({
      currentStep: PurchaseStep.CHECKING_BALANCE,
      stepData: {
        [PurchaseStep.CHECKING_BALANCE]: {},
        [PurchaseStep.PREPARING_QUOTE]: {},
        [PurchaseStep.BRIDGING_USDC]: {},
        [PurchaseStep.WAITING_SETTLEMENT]: {},
        [PurchaseStep.SWAPPING_TOKEN]: {},
        [PurchaseStep.COMPLETED]: {},
        [PurchaseStep.FAILED]: {},
      },
      transactions: [],
    });

    // Emit purchase request
    const purchaseData = {
      tokenAddress,
      chainId,
      amount,
      userAddress: (user as any)?.wallet_address,
    };
    
    console.log('📡 PurchaseFlow: Emitting start-token-purchase event', purchaseData);
    socketRef.current.emit("start-token-purchase", purchaseData);
    
    // Add a timeout to detect stuck purchase flow
    setTimeout(() => {
      if (progress.currentStep === PurchaseStep.CHECKING_BALANCE && isPurchasing) {
        console.error('⏰ PurchaseFlow: Purchase flow timeout - still checking balance after 30 seconds');
        setProgress(prev => ({
          ...prev,
          currentStep: PurchaseStep.FAILED,
          stepData: {
            ...prev.stepData,
            [PurchaseStep.FAILED]: {
              errorMessage: 'Purchase flow timed out during balance check. Please try again.',
              retryable: true,
              failedStep: PurchaseStep.CHECKING_BALANCE
            },
          },
        }));
        setIsPurchasing(false);
      }
    }, 30000); // 30 second timeout
  };

  const handleRetryPurchase = () => {
    if (progress.stepData[PurchaseStep.FAILED]?.retryable) {
      handleStartPurchase();
    }
  };

  const formatTime = (seconds: number): string => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, "0")}`;
  };

  const getStepIcon = (step: PurchaseStep) => {
    if (step === progress.currentStep) {
      if (step === PurchaseStep.FAILED) {
        return <AlertCircle className="h-6 w-6 text-red-500" />;
      } else if (step === PurchaseStep.COMPLETED) {
        return <CheckCircle className="h-6 w-6 text-green-500" />;
      } else {
        return <Loader className="h-6 w-6 animate-spin text-blue-500" />;
      }
    } else if (getStepOrder(step) < getStepOrder(progress.currentStep)) {
      return <CheckCircle className="h-6 w-6 text-green-500" />;
    } else {
      return <Clock className="h-6 w-6 text-gray-400" />;
    }
  };

  const getStepOrder = (step: PurchaseStep): number => {
    const order = {
      [PurchaseStep.CHECKING_BALANCE]: 0,
      [PurchaseStep.PREPARING_QUOTE]: 1,
      [PurchaseStep.BRIDGING_USDC]: 2,
      [PurchaseStep.WAITING_SETTLEMENT]: 3,
      [PurchaseStep.SWAPPING_TOKEN]: 4,
      [PurchaseStep.COMPLETED]: 5,
      [PurchaseStep.FAILED]: 5,
    };
    return order[step];
  };

  const getStepTitle = (step: PurchaseStep): string => {
    const titles = {
      [PurchaseStep.CHECKING_BALANCE]: "Checking Balance",
      [PurchaseStep.PREPARING_QUOTE]: "Preparing Quote",
      [PurchaseStep.BRIDGING_USDC]: "Bridging USDC",
      [PurchaseStep.WAITING_SETTLEMENT]: "Waiting for Settlement",
      [PurchaseStep.SWAPPING_TOKEN]: "Swapping to Token",
      [PurchaseStep.COMPLETED]: "Purchase Complete",
      [PurchaseStep.FAILED]: "Purchase Failed",
    };
    return titles[step];
  };

  const getStepDescription = (step: PurchaseStep): string => {
    const current = progress.stepData[step] as any;

    switch (step) {
      case PurchaseStep.CHECKING_BALANCE:
        return current.isMultiChain
          ? "Checking multi-chain balance distribution"
          : "Verifying USDC balance";

      case PurchaseStep.PREPARING_QUOTE:
        return current.bridgeRequired
          ? `Quote prepared, bridging from ${current.sourceChainName} required`
          : "Quote prepared for same-chain swap";

      case PurchaseStep.BRIDGING_USDC:
        return `Bridging ${current.amount} USDC from ${current.fromChain} to ${current.toChain}`;

      case PurchaseStep.WAITING_SETTLEMENT:
        return countdownTimer > 0
          ? `Waiting for bridge settlement (${formatTime(countdownTimer)} remaining)`
          : "Waiting for bridge settlement to complete";

      case PurchaseStep.SWAPPING_TOKEN:
        return `Swapping USDC to ${current.tokenSymbol} (${current.expectedAmount} expected)`;

      case PurchaseStep.COMPLETED:
        return `Successfully purchased ${current.finalAmount} tokens`;

      case PurchaseStep.FAILED:
        return current.errorMessage || "Purchase failed";

      default:
        return "";
    }
  };

  const renderTransactionList = () => {
    if (progress.transactions.length === 0) return null;

    return (
      <div className="mt-6">
        <h4 className="mb-3 text-sm font-medium text-white">Transactions</h4>
        <div className="space-y-2">
          {progress.transactions.map((tx) => (
            <div
              key={tx.id}
              className="flex items-center justify-between rounded-lg bg-gray-800 p-3"
            >
              <div className="flex items-center space-x-3">
                <div className="flex items-center space-x-2">
                  {tx.status === "pending" && (
                    <Loader className="h-4 w-4 animate-spin text-yellow-500" />
                  )}
                  {tx.status === "completed" && (
                    <CheckCircle className="h-4 w-4 text-green-500" />
                  )}
                  {tx.status === "failed" && (
                    <AlertCircle className="h-4 w-4 text-red-500" />
                  )}
                  <span className="text-sm text-white capitalize">
                    {tx.type}
                  </span>
                </div>
                {tx.chainName && (
                  <span className="text-xs text-gray-400">
                    on {tx.chainName}
                  </span>
                )}
              </div>
              {tx.hash && tx.blockExplorerUrl && (
                <a
                  href={`${tx.blockExplorerUrl}/tx/${tx.hash}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center space-x-1 text-blue-400 hover:text-blue-300"
                >
                  <span className="text-xs">View</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
      <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-purple-500/30 bg-gradient-to-br from-gray-900 via-purple-900/20 to-gray-900">
        <div className="p-6">
          {/* Header */}
          <div className="mb-6 flex items-center justify-between">
            <h3 className="text-xl font-bold text-white">
              Purchase {tokenData?.symbol || "Token"}
            </h3>
            <button
              onClick={onClose}
              className="rounded-lg p-2 transition-colors hover:bg-gray-800"
            >
              <X className="h-5 w-5 text-gray-400" />
            </button>
          </div>

          {/* Token Info */}
          <div className="mb-6 rounded-lg bg-gray-800/50 p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="font-medium text-white">{tokenData?.name}</p>
                <p className="text-sm text-gray-400">{tokenData?.symbol}</p>
              </div>
              <div className="text-right">
                <p className="font-medium text-white">${amount}</p>
                <p className="text-sm text-gray-400">Purchase Amount</p>
              </div>
            </div>
          </div>

          {/* Progress Steps */}
          <div className="mb-6 space-y-4">
            {Object.values(PurchaseStep)
              .filter(
                (step) =>
                  step !== PurchaseStep.FAILED ||
                  progress.currentStep === PurchaseStep.FAILED,
              )
              .map((step, index) => {
                const isActive = step === progress.currentStep;
                const isCompleted =
                  getStepOrder(step) < getStepOrder(progress.currentStep);

                return (
                  <div
                    key={step}
                    className={`flex items-start space-x-3 ${isActive ? "opacity-100" : isCompleted ? "opacity-75" : "opacity-50"}`}
                  >
                    <div className="mt-0.5 flex-shrink-0">
                      {getStepIcon(step)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <h4
                        className={`text-sm font-medium ${isActive ? "text-white" : "text-gray-300"}`}
                      >
                        {getStepTitle(step)}
                      </h4>
                      <p className="mt-1 text-xs text-gray-400">
                        {getStepDescription(step)}
                      </p>
                    </div>
                    {index < Object.values(PurchaseStep).length - 2 && (
                      <ArrowRight className="mt-1 h-4 w-4 text-gray-600" />
                    )}
                  </div>
                );
              })}
          </div>

          {/* Transaction List */}
          {renderTransactionList()}

          {/* Action Buttons */}
          <div className="flex space-x-3">
            {!isPurchasing &&
              progress.currentStep !== PurchaseStep.COMPLETED &&
              progress.currentStep !== PurchaseStep.FAILED && (
                <Button
                  onClick={handleStartPurchase}
                  className="flex-1 bg-gradient-to-r from-purple-600 to-blue-600 hover:from-purple-700 hover:to-blue-700"
                >
                  Start Purchase
                </Button>
              )}

            {progress.currentStep === PurchaseStep.FAILED &&
              progress.stepData[PurchaseStep.FAILED]?.retryable && (
                <Button
                  onClick={handleRetryPurchase}
                  className="flex-1 bg-gradient-to-r from-orange-600 to-red-600 hover:from-orange-700 hover:to-red-700"
                >
                  <RefreshCw className="mr-2 h-4 w-4" />
                  Retry Purchase
                </Button>
              )}

            {progress.currentStep === PurchaseStep.COMPLETED && (
              <Button
                onClick={onClose}
                className="flex-1 bg-gradient-to-r from-green-600 to-emerald-600 hover:from-green-700 hover:to-emerald-700"
              >
                <CheckCircle className="mr-2 h-4 w-4" />
                Done
              </Button>
            )}

            <Button
              onClick={onClose}
              variant="outline"
              className="border-gray-600 px-6 text-gray-300 hover:bg-gray-800"
            >
              Close
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
