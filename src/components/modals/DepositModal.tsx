import { useEffect, useState } from "react";

import { logError } from "@/lib/errorLogger";
import { getWalletClient } from "@/provider/viem";
import { dispatch, useSelector } from "@/store";
import { setDepositModal } from "@/store/slices/modal";
import { useConnectModal } from "@rainbow-me/rainbowkit";
import { toast } from "sonner";
import { createPublicClient, formatUnits, http, parseUnits } from "viem";
import { arbitrum, avalanche, base, mainnet, optimism } from "viem/chains";
import { useAccount, useSwitchChain } from "wagmi";

import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Input } from "@/components/ui/input";

const API_URL = import.meta.env.VITE_SERVER_URL || "http://localhost:3005";
const INFURA_API_KEY = import.meta.env.VITE_INFURA_API_KEY;

// Chain configurations
const CHAIN_CONFIGS: Record<
  string,
  {
    id: number;
    name: string;
    viemChain: any;
    rpcUrl: string;
  }
> = {
  ethereum: {
    id: 1,
    name: "Ethereum",
    viemChain: mainnet,
    rpcUrl: `https://mainnet.infura.io/v3/${INFURA_API_KEY}`,
  },
  arbitrum: {
    id: 42161,
    name: "Arbitrum",
    viemChain: arbitrum,
    rpcUrl: "https://arb1.arbitrum.io/rpc",
  },
  optimism: {
    id: 10,
    name: "Optimism",
    viemChain: optimism,
    rpcUrl: "https://mainnet.optimism.io",
  },
  base: {
    id: 8453,
    name: "Base",
    viemChain: base,
    rpcUrl: "https://mainnet.base.org",
  },
  avalanche: {
    id: 43114,
    name: "Avalanche",
    viemChain: avalanche,
    rpcUrl: "https://api.avax.network/ext/bc/C/rpc",
  },
};

// ERC20 ABI for balance and transfer functions
const ERC20_ABI = [
  {
    inputs: [{ name: "account", type: "address" }],
    name: "balanceOf",
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    name: "transfer",
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "nonpayable",
    type: "function",
  },
] as const;

interface TokenData {
  address: string;
  network: string;
  decimals: number;
}

export const DepositModal = () => {
  const { isConnected, address, chain } = useAccount();
  const { openConnectModal } = useConnectModal();
  const { switchChain } = useSwitchChain();

  // Redux state
  const { isOpen, data } = useSelector((state) => state.modal.depositModal);
  const cdpWalletAddress = data?.cdpWalletAddress || "";

  // Local state
  const [selectedChain, setSelectedChain] = useState<string>("base");
  const [selectedToken, setSelectedToken] = useState<string>("usdc");
  const [amount, setAmount] = useState<string>("");
  const [tokenAddresses, setTokenAddresses] = useState<
    Record<string, TokenData[]>
  >({});
  const [usdcBalance, setUsdcBalance] = useState<string>("0");
  const [isLoading, setIsLoading] = useState(false);
  const [isLoadingBalance, setIsLoadingBalance] = useState(false);

  // Close modal handler
  const handleClose = () => {
    dispatch(setDepositModal([false]));
  };

  // Fetch token addresses on component mount
  useEffect(() => {
    const fetchTokenAddresses = async () => {
      try {
        const response = await fetch(`${API_URL}/api/tokens/addresses`);
        const data = await response.json();

        if (data.success) {
          setTokenAddresses(data.tokens);
        }
      } catch (error) {
        console.error("Failed to fetch token addresses:", error);
        toast.error("Failed to load token data");
      }
    };

    if (isOpen) {
      fetchTokenAddresses();
    }
  }, [isOpen]);

  // Get current chain's USDC token data
  const getCurrentTokenData = (): TokenData | null => {
    const tokens = tokenAddresses[selectedToken];
    if (!tokens) return null;

    return tokens.find((token) => token.network === selectedChain) || null;
  };

  // Fetch USDC balance when chain or wallet changes
  useEffect(() => {
    const fetchUsdcBalance = async () => {
      if (!isConnected || !address || !tokenAddresses[selectedToken]) {
        setUsdcBalance("0");
        return;
      }

      const tokenData = getCurrentTokenData();
      if (!tokenData) {
        setUsdcBalance("0");
        return;
      }

      setIsLoadingBalance(true);

      try {
        const chainConfig = CHAIN_CONFIGS[selectedChain];
        console.log(
          `Fetching balance for ${selectedChain} using RPC: ${chainConfig.rpcUrl}`,
        );

        const publicClient = createPublicClient({
          chain: chainConfig.viemChain,
          transport: http(chainConfig.rpcUrl),
        });

        const balance = await publicClient.readContract({
          address: tokenData.address as `0x${string}`,
          abi: ERC20_ABI,
          functionName: "balanceOf",
          args: [address as `0x${string}`],
        });

        const formattedBalance = formatUnits(
          balance as bigint,
          tokenData.decimals,
        );
        setUsdcBalance(formattedBalance);
      } catch (error) {
        console.error(
          `Error fetching USDC balance for ${selectedChain}:`,
          error,
        );
        console.error("RPC URL used:", CHAIN_CONFIGS[selectedChain]?.rpcUrl);
        console.error("Token address:", tokenData?.address);
        console.error("User address:", address);
        setUsdcBalance("0");
        toast.error(`Failed to fetch balance for ${selectedChain}`);
      } finally {
        setIsLoadingBalance(false);
      }
    };

    fetchUsdcBalance();
  }, [isConnected, address, selectedChain, selectedToken, tokenAddresses]);

  // Handle chain switch
  const handleChainChange = async (newChain: string) => {
    setSelectedChain(newChain);

    if (isConnected && chain) {
      const chainConfig = CHAIN_CONFIGS[newChain];
      if (chain.id !== chainConfig.id) {
        try {
          await switchChain({ chainId: chainConfig.id });
        } catch (error) {
          console.error("Failed to switch chain:", error);
          toast.error("Failed to switch network");
        }
      }
    }
  };

  // Handle deposit
  const handleDeposit = async () => {
    if (!isConnected || !address || !amount) {
      return;
    }

    const tokenData = getCurrentTokenData();
    if (!tokenData) {
      toast.error("Token not supported on selected chain");
      return;
    }

    const amountValue = parseFloat(amount);
    const balanceValue = parseFloat(usdcBalance);

    if (amountValue <= 0) {
      toast.error("Please enter a valid amount");
      return;
    }

    if (amountValue > balanceValue) {
      toast.error("Insufficient balance");
      return;
    }

    setIsLoading(true);

    try {
      console.log(
        `Starting deposit - Current chain: ${chain?.id}, Selected: ${selectedChain}, Target: ${CHAIN_CONFIGS[selectedChain].id}`,
      );

      // Verify we're on the correct chain before proceeding
      const targetChainConfig = CHAIN_CONFIGS[selectedChain];
      if (chain?.id !== targetChainConfig.id) {
        throw new Error(
          `Chain mismatch: wallet is on ${chain?.id} but trying to deposit on ${targetChainConfig.id}`,
        );
      }

      const walletClient = await getWalletClient(targetChainConfig.viemChain);
      if (!walletClient) {
        throw new Error("Wallet client not available");
      }

      console.log(`Wallet client chain:`, walletClient.chain);
      console.log(`Token data:`, tokenData);

      // Convert amount to proper units (USDC has 6 decimals)
      const amountInUnits = parseUnits(amount, tokenData.decimals);

      console.log(
        `Executing transfer: ${amount} USDC (${amountInUnits}) to ${cdpWalletAddress}`,
      );
      console.log(`Contract address: ${tokenData.address}`);
      console.log(`From address: ${address}`);

      // Execute transfer on the specific chain
      const hash = await walletClient.writeContract({
        address: tokenData.address as `0x${string}`,
        abi: ERC20_ABI,
        functionName: "transfer",
        args: [cdpWalletAddress as `0x${string}`, amountInUnits],
        account: address as `0x${string}`,
        chain: targetChainConfig.viemChain, // Explicitly specify the chain
      });

      toast.success(`Deposit initiated! Transaction: ${hash}`);

      // Reset form
      setAmount("");

      // Refresh balance after a delay
      setTimeout(() => {
        // Trigger balance refresh by changing a dependency
        setIsLoadingBalance(true);
      }, 2000);
    } catch (error) {
      console.error("Deposit failed:", error);
      logError("Deposit transaction failed", error, {
        section: "deposit",
        selectedChain,
        amount,
        currentChainId: chain?.id,
        targetChainId: CHAIN_CONFIGS[selectedChain].id,
      });
      toast.error("Deposit failed. Please try again.");
    } finally {
      setIsLoading(false);
    }
  };

  // Handle button click - either switch chain or deposit
  const handleButtonClick = async () => {
    if (!isConnected) {
      openConnectModal?.();
      return;
    }

    // Check if we need to switch chains first
    const targetChainConfig = CHAIN_CONFIGS[selectedChain];
    console.log(`Current wagmi chain: ${chain?.id} (${chain?.name})`);
    console.log(
      `Target chain: ${targetChainConfig.id} (${targetChainConfig.name})`,
    );

    if (chain?.id !== targetChainConfig.id) {
      // Just switch chain, don't proceed with deposit
      setIsLoading(true);
      try {
        console.log(
          `Attempting to switch from chain ${chain?.id} to ${targetChainConfig.id} (${selectedChain})`,
        );

        toast.info(`Switching to ${targetChainConfig.name}...`);

        const result = await switchChain({ chainId: targetChainConfig.id });
        console.log(`Switch chain result:`, result);

        // Wait longer for the chain switch to complete and wagmi to update
        await new Promise((resolve) => setTimeout(resolve, 2000));

        toast.success(`Switched to ${targetChainConfig.name}`);
      } catch (error) {
        console.error("Failed to switch chain:", error);

        // Check if it's a user rejection
        const errorMessage =
          error instanceof Error ? error.message : String(error);
        if (
          errorMessage.includes("rejected") ||
          errorMessage.includes("denied")
        ) {
          toast.error("Chain switch was cancelled by user");
        } else {
          toast.error(
            `Failed to switch to ${targetChainConfig.name}: ${errorMessage}`,
          );
        }
      } finally {
        setIsLoading(false);
      }
      return;
    }

    // If we're on the correct chain, proceed with deposit
    await handleDeposit();
  };

  // Check if deposit should be disabled
  const isDepositDisabled = () => {
    if (isLoading) return true;

    // If not connected, don't disable (let button handle connection)
    if (!isConnected) return false;

    // Check if we need to switch chains first
    const targetChainConfig = CHAIN_CONFIGS[selectedChain];
    if (chain?.id !== targetChainConfig.id) {
      return false; // Enable button for chain switching
    }

    // If we're on the correct chain, validate amount and balance
    if (!amount) return true;

    const amountValue = parseFloat(amount);
    const balanceValue = parseFloat(usdcBalance);

    return amountValue <= 0 || amountValue > balanceValue;
  };

  // Get button text
  const getButtonText = () => {
    if (!isConnected) return "Connect Wallet";
    if (isLoading) return "Processing...";

    // Check if we need to switch chains
    const targetChainConfig = CHAIN_CONFIGS[selectedChain];
    console.log(
      `Button text check - Current: ${chain?.id}, Target: ${targetChainConfig.id}, Selected: ${selectedChain}`,
    );

    if (chain?.id !== targetChainConfig.id) {
      return `Switch to ${targetChainConfig.name}`;
    }

    const amountValue = parseFloat(amount || "0");
    const balanceValue = parseFloat(usdcBalance);

    if (amountValue > balanceValue) return "Insufficient Balance";

    return "Deposit";
  };

  return (
    <Drawer open={isOpen} onOpenChange={handleClose}>
      <DrawerContent className="bg-black p-4 text-white focus:outline-none">
        <DrawerHeader className="flex flex-col items-center">
          <DrawerTitle className="font-secondary text-accent text-center text-3xl">
            Deposit to CDP Wallet
          </DrawerTitle>
          <DrawerDescription className="text-secondary my-2 text-center text-sm">
            Transfer USDC from your wallet to your CDP wallet
          </DrawerDescription>
        </DrawerHeader>

        <div className="space-y-4 p-4">
          {/* Connection Status */}
          <div className="bg-primary/10 flex items-center justify-between rounded-lg p-3">
            <span className="text-secondary text-sm">Wallet Status:</span>
            <span className="font-mono text-sm">
              {isConnected ? (
                <span className="text-accent">
                  {address?.slice(0, 6)}...{address?.slice(-4)}
                </span>
              ) : (
                <span className="text-red-400">Not Connected</span>
              )}
            </span>
          </div>

          {/* Chain Selection */}
          <div>
            <label className="text-accent mb-2 block text-sm font-medium">
              Network
            </label>
            <select
              value={selectedChain}
              onChange={(e) => handleChainChange(e.target.value)}
              className="bg-primary border-accent focus:ring-accent w-full rounded-lg border p-3 text-white focus:ring-2 focus:outline-none"
            >
              {Object.entries(CHAIN_CONFIGS).map(([key, config]) => (
                <option key={key} value={key} className="bg-primary text-white">
                  {config.name}
                </option>
              ))}
            </select>
          </div>

          {/* Token Selection */}
          <div>
            <label className="text-accent mb-2 block text-sm font-medium">
              Token
            </label>
            <select
              value={selectedToken}
              onChange={(e) => setSelectedToken(e.target.value)}
              className="bg-primary border-accent focus:ring-accent w-full rounded-lg border p-3 text-white focus:ring-2 focus:outline-none"
            >
              <option value="usdc" className="bg-primary text-white">
                USDC
              </option>
            </select>
          </div>

          {/* Amount Input */}
          <div>
            <label className="text-accent mb-2 block text-sm font-medium">
              Amount
            </label>
            <Input
              type="number"
              step="0.000001"
              min="0"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0.00"
              className="bg-primary border-accent placeholder:text-secondary text-white"
            />
          </div>

          {/* Balance Display */}
          <div className="bg-primary/10 rounded-lg p-3">
            <div className="flex items-center justify-between">
              <span className="text-secondary text-sm">Your Balance:</span>
              <span className="text-accent font-mono text-sm">
                {isLoadingBalance
                  ? "Loading..."
                  : `${parseFloat(usdcBalance).toFixed(6)} USDC`}
              </span>
            </div>
          </div>

          {/* Action Button */}
          <Button
            onClick={handleButtonClick}
            disabled={isConnected && isDepositDisabled()}
            className="bg-accent hover:bg-accent/80 w-full py-3 font-semibold text-black"
          >
            {getButtonText()}
          </Button>
        </div>
      </DrawerContent>
    </Drawer>
  );
};
