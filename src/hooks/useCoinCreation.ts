import { useEffect, useRef, useState } from "react";

import { useAuth } from "@/contexts/AuthContext";
import { IPFSService } from "@/services/IPFSService";
import {
  DeployCurrency,
  InitialPurchaseCurrency,
  ValidMetadataURI,
  createCoinCall,
  getCoinCreateFromLogs,
  validateMetadataURIContent,
} from "@zoralabs/coins-sdk";
import { type TransactionReceipt, parseEther } from "viem";
import { base, baseSepolia } from "viem/chains";
import {
  useAccount,
  useSimulateContract,
  useSwitchChain,
  useWaitForTransactionReceipt,
  useWriteContract,
} from "wagmi";

import type { ChatMessage } from "@/types/slices";

export interface CoinData {
  name: string;
  symbol: string;
  description: string;
  imageFile: File | null;
  musicFile: File | null;
}

export interface CoinCreationState {
  isCreatingCoin: boolean;
  isUploadingMetadata: boolean;
  isWaitingForConfirmation: boolean;
  isDownloadingMusic: boolean;
  downloadProgress: number;
  error: string;
  successMessage: string;
  deployedCoinAddress: string;
  currentTransactionHash: string;
  contractCallParams: any;
  isUpdatingBackend: boolean;
  backendUpdated: boolean;
  backendUpdateError: string;
  lastBackendPayload: null | { coinAddress: string; metadata: any };
  confirmationEnabled: boolean;
  // Store IPFS references created during metadata preparation so we can reuse
  lastImageIpfsUrl?: string | null;
  lastMetadataUri?: string | null;
}

export const useCoinCreation = (musicGenerationId?: string) => {
  const { address, isConnected, chain } = useAccount();
  const { token, isMiniApp } = useAuth();
  const { switchChain } = useSwitchChain();

  const isDev = import.meta.env.VITE_ENVIRONMENT == "development";
  const targetChainId = isDev ? baseSepolia.id : base.id;

  const [coinData, setCoinData] = useState<CoinData>({
    name: "",
    symbol: "",
    description: "",
    imageFile: null,
    musicFile: null,
  });

  // Optional initial liquidity purchase (Base mainnet only)
  const [initialPurchaseEnabled, setInitialPurchaseEnabled] =
    useState<boolean>(false);
  const [initialPurchaseAmountEth, setInitialPurchaseAmountEth] =
    useState<string>("0.01");

  const [state, setState] = useState<CoinCreationState>({
    isCreatingCoin: false,
    isUploadingMetadata: false,
    isWaitingForConfirmation: false,
    isDownloadingMusic: false,
    downloadProgress: 0,
    error: "",
    successMessage: "",
    deployedCoinAddress: "",
    currentTransactionHash: "",
    contractCallParams: null,
    isUpdatingBackend: false,
    backendUpdated: false,
    backendUpdateError: "",
    lastBackendPayload: null,
    confirmationEnabled: false,
    lastImageIpfsUrl: null,
    lastMetadataUri: null,
  });

  const SERVER_URL = import.meta.env.VITE_SERVER_URL;

  // Debounce/guard refs
  const hasProcessedConfirmationRef = useRef<string | null>(null);
  const backendUpdateInFlightRef = useRef<boolean>(false);

  // Wagmi hooks
  const {
    writeContractAsync,
    isPending: isWriting,
    data: txHash,
  } = useWriteContract();

  const { data: simulationData } = useSimulateContract({
    ...state.contractCallParams,
    query: {
      enabled: !!state.contractCallParams,
    },
  });

  const { data: receipt, isSuccess: isConfirmed } =
    useWaitForTransactionReceipt({
      hash: txHash as `0x${string}`,
    });

  // Clear contract parameters when wallet connection changes
  useEffect(() => {
    if (!isConnected || !address) {
      updateState({ contractCallParams: null });
    }
  }, [isConnected, address]);

  // Update state helper
  const updateState = (updates: Partial<CoinCreationState>) => {
    setState((prev) => ({ ...prev, ...updates }));
  };

  // Clear state helper
  const clearState = () => {
    setState({
      isCreatingCoin: false,
      isUploadingMetadata: false,
      isWaitingForConfirmation: false,
      isDownloadingMusic: false,
      downloadProgress: 0,
      error: "",
      successMessage: "",
      deployedCoinAddress: "",
      currentTransactionHash: "",
      contractCallParams: null,
      isUpdatingBackend: false,
      backendUpdated: false,
      backendUpdateError: "",
      lastBackendPayload: null,
      confirmationEnabled: false,
      lastImageIpfsUrl: null,
      lastMetadataUri: null,
    });
    setInitialPurchaseEnabled(false);
    setInitialPurchaseAmountEth("0.01");
  };

  // Download music file
  const downloadMusicFile = async (musicData: ChatMessage | null) => {
    if (!musicData?.musicData?.audioUrl) {
      updateState({
        error:
          "No music data available. Please try creating a coin from a music message.",
      });
      return null;
    }

    updateState({ isDownloadingMusic: true, downloadProgress: 0, error: "" });

    try {
      const response = await fetch(musicData.musicData.audioUrl, {
        mode: "cors",
      });

      if (!response.ok) {
        throw new Error(`Failed to fetch music file: ${response.status}`);
      }

      // Simulate download progress
      const reader = response.body?.getReader();
      const contentLength = response.headers.get("content-length");
      const total = contentLength ? parseInt(contentLength) : 0;
      let receivedLength = 0;

      if (reader) {
        // Preallocate a single buffer when size is known to avoid keeping many chunks in memory
        const preallocatedBuffer = total > 0 ? new Uint8Array(total) : null;
        const chunks: Uint8Array[] = [];

        while (true) {
          const { done, value } = await reader.read();

          if (done) break;

          if (value) {
            if (preallocatedBuffer) {
              preallocatedBuffer.set(value, receivedLength);
            } else {
              chunks.push(value);
            }

            receivedLength += value.length;

            if (total > 0) {
              const progress = (receivedLength / total) * 100;
              updateState({ downloadProgress: progress });
            }
          }
        }

        const musicBlob = preallocatedBuffer
          ? new Blob([preallocatedBuffer], {
              type: "audio/mpeg",
            })
          : new Blob(chunks as BlobPart[], {
              type: "audio/mpeg",
            });

        const musicFile = new File(
          [musicBlob],
          `${musicData.musicData?.title || "music"}.mp3`,
          { type: "audio/mpeg" },
        );

        setCoinData((prev) => ({
          ...prev,
          musicFile,
          name: musicData.musicData?.title || prev.name,
        }));

        return musicFile;
      }

      return null;
    } catch (error) {
      console.error("Failed to download music file:", error);
      updateState({
        error: "Failed to download music file. Please try again.",
      });
      return null;
    } finally {
      updateState({ isDownloadingMusic: false, downloadProgress: 0 });
    }
  };

  // Generate symbol from name
  const generateSymbolFromName = (name: string): string => {
    return name
      .split(" ")
      .map((word) => word.charAt(0).toUpperCase())
      .join("")
      .slice(0, 6);
  };

  // Create metadata URI
  const createMetadataURI = async (): Promise<ValidMetadataURI> => {
    if (!coinData.imageFile) {
      throw new Error("Image file is required");
    }

    updateState({ isUploadingMetadata: true, error: "" });

    try {
      // Upload image to IPFS
      const imageURI = await IPFSService.uploadImage(
        coinData.imageFile,
        token || undefined,
      );
      console.log("🖼️ Image uploaded to IPFS:", imageURI);

      // Store for later reuse (avoid re-uploading during backend update)
      updateState({ lastImageIpfsUrl: imageURI });

      // Create metadata object
      const metadata = {
        name: coinData.name,
        symbol: coinData.symbol,
        description: coinData.description,
        image: imageURI,
        attributes: [
          {
            trait_type: "Type",
            value: "Music Coin",
          },
          {
            trait_type: "Artist",
            value: coinData.name,
          },
        ],
      };

      // Upload metadata to IPFS
      const metadataURI = await IPFSService.uploadMetadata(
        metadata,
        token || undefined,
      );
      console.log("📄 Metadata uploaded to IPFS:", metadataURI);

      // Validate metadata URI
      await validateMetadataURIContent(metadataURI as ValidMetadataURI);

      // Store for later reuse if needed
      updateState({ lastMetadataUri: metadataURI as string });

      return metadataURI as ValidMetadataURI;
    } catch (error) {
      console.error("Error creating metadata URI:", error);
      throw new Error("Failed to create metadata URI");
    } finally {
      updateState({ isUploadingMetadata: false });
    }
  };

  // Prepare coin creation
  const prepareCoinCreation = async () => {
    console.log("🔍 Debug - prepareCoinCreation called:", {
      isConnected,
      address,
      hasAddress: !!address,
    });

    if (!isConnected) {
      updateState({ error: "Please connect your wallet first" });
      return false;
    }

    if (!address) {
      updateState({
        error: "Wallet address not available. Please reconnect your wallet.",
      });
      return false;
    }

    if (!coinData.imageFile || !coinData.musicFile) {
      updateState({ error: "Please select both image and music files" });
      return false;
    }

    if (!coinData.name || !coinData.symbol || !coinData.description) {
      updateState({ error: "Please fill in all required fields" });
      return false;
    }

    updateState({ isCreatingCoin: true, error: "", successMessage: "" });

    try {
      // Create metadata URI
      const metadataURI = await createMetadataURI();

      // Log metadata creation
      console.log("📝 Metadata Created:", {
        name: coinData.name,
        symbol: coinData.symbol,
        description: coinData.description,
        metadataURI: metadataURI,
        imageFile: coinData.imageFile?.name,
        musicFile: coinData.musicFile?.name,
        timestamp: new Date().toISOString(),
      });

      // Determine currency: Base mainnet -> ZORA (per docs), else ETH
      const currency =
        targetChainId === base.id ? DeployCurrency.ZORA : DeployCurrency.ETH;

      // Prepare coin creation parameters
      const coinParams: any = {
        name: coinData.name,
        symbol: coinData.symbol,
        uri: metadataURI,
        payoutRecipient: address as `0x${string}`,
        chainId: targetChainId,
        currency,
      };

      // Optional initial purchase (Base mainnet only, ETH input)
      if (targetChainId === base.id && initialPurchaseEnabled) {
        const amountWei = parseEther(initialPurchaseAmountEth || "0");
        if (amountWei <= 0n) {
          updateState({
            error: "Initial purchase amount must be greater than 0",
          });
          updateState({ isCreatingCoin: false });
          return false;
        }
        coinParams.initialPurchase = {
          currency: InitialPurchaseCurrency.ETH,
          amount: amountWei,
        };
      }

      // Create the coin using Zora SDK with wagmi
      const contractCallParams = await createCoinCall(coinParams);
      updateState({ contractCallParams });

      updateState({
        successMessage:
          "Coin creation parameters prepared! Click 'Create Coin' to proceed.",
        isCreatingCoin: false,
      });

      return true;
    } catch (error) {
      console.error("Error creating coin:", error);
      updateState({
        error: error instanceof Error ? error.message : "Failed to create coin",
        isCreatingCoin: false,
      });
      return false;
    }
  };

  // Create coin
  const createCoin = async () => {
    console.log("🔍 Debug - createCoin called:", {
      hasContractCallParams: !!state.contractCallParams,
      hasSimulationData: !!simulationData,
      isConnected,
      address,
    });

    if (!state.contractCallParams) {
      updateState({
        error:
          "Contract parameters not ready. Please try preparing the coin again.",
      });
      return false;
    }

    // Ensure wallet is on the correct network before sending tx
    if (chain?.id !== targetChainId) {
      try {
        switchChain({ chainId: targetChainId });
        updateState({
          successMessage:
            "Switched network. Please click 'Create Coin' again to continue.",
        });
      } catch {
        updateState({
          error:
            "Failed to switch network. Please approve the network change in your wallet or switch manually and try again.",
        });
      }
      return false;
    }

    if (!simulationData) {
      updateState({
        error:
          "Transaction simulation failed. Please check your wallet connection and try again.",
      });
      return false;
    }

    try {
      // Send transaction and get hash
      const hash = await writeContractAsync(state.contractCallParams);
      updateState({
        currentTransactionHash: hash,
        isWaitingForConfirmation: true,
        successMessage: "Transaction submitted! Waiting for confirmation...",
        confirmationEnabled: true,
      });

      console.log("🔗 Transaction Hash:", hash);
      console.log(
        "🔍 View on Explorer:",
        `https://sepolia.basescan.org/tx/${hash}`,
      );

      // Log coin creation details
      console.log("🎯 Coin Creation Details:", {
        name: coinData.name,
        symbol: coinData.symbol,
        description: coinData.description,
        creator: address,
        network: "Base Sepolia Testnet",
        contractParams: state.contractCallParams,
        simulationData: simulationData,
        timestamp: new Date().toISOString(),
      });

      return true;
    } catch (error) {
      console.error("Error writing contract:", error);
      updateState({ error: "Failed to submit transaction. Please try again." });
      return false;
    }
  };

  // Safely extract deployed address from receipt
  const isHexAddress = (value: unknown): value is `0x${string}` =>
    typeof value === "string" && /^0x[a-fA-F0-9]{40}$/.test(value);

  const extractDeployedAddressFromReceipt = (r: TransactionReceipt): string => {
    try {
      // SDK helper (types may not line up perfectly at compile time)
      const coinDeployment = getCoinCreateFromLogs(r as unknown as any);
      const coinAddress = (coinDeployment as { coin?: string } | null)?.coin;
      if (isHexAddress(coinAddress)) return coinAddress;
    } catch {
      // ignore and try fallbacks
    }

    // Fallback: first log address
    const firstLogAddress =
      (r.logs &&
        r.logs.length > 0 &&
        (r.logs[0] as { address?: string }).address) ||
      "";
    if (isHexAddress(firstLogAddress)) return firstLogAddress;

    // Fallback: contractAddress if present on this receipt impl
    const contractAddress = (r as unknown as { contractAddress?: string })
      .contractAddress;
    if (isHexAddress(contractAddress)) return contractAddress;

    return "";
  };

  // Handle transaction confirmation
  const handleTransactionConfirmation = async () => {
    if (isConfirmed && receipt) {
      const r = receipt as TransactionReceipt;

      // Prevent duplicate processing for the same transaction
      const txHash = r.transactionHash as string;
      if (hasProcessedConfirmationRef.current === txHash) return;
      hasProcessedConfirmationRef.current = txHash;

      console.log("✅ Transaction confirmed:", r);

      // Extract deployed coin address from receipt logs using SDK/helper
      let deployedAddress = extractDeployedAddressFromReceipt(r);
      if (!deployedAddress) {
        deployedAddress = "Address not available";
      }

      updateState({
        deployedCoinAddress: deployedAddress,
        successMessage: `Coin created successfully! Contract: ${deployedAddress}`,
        isWaitingForConfirmation: false,
        confirmationEnabled: false,
      });

      console.log("🎉 Coin deployed at:", deployedAddress);

      // Call backend to update music generation with coin info
      if (
        musicGenerationId &&
        !state.backendUpdated &&
        !backendUpdateInFlightRef.current
      ) {
        backendUpdateInFlightRef.current = true;
        try {
          await updateBackendWithCoinInfo(deployedAddress);
        } finally {
          backendUpdateInFlightRef.current = false;
        }
      }
    }
  };

  // Helper to update backend with coin info and handle retry state
  const updateBackendWithCoinInfo = async (deployedAddress: string) => {
    try {
      updateState({ isUpdatingBackend: true, backendUpdateError: "" });

      // Reuse the already-uploaded image URL to avoid duplicate IPFS uploads
      const coverFromState =
        state.lastImageIpfsUrl ??
        state.lastBackendPayload?.metadata?.cover ??
        null;

      const metadata = {
        title: coinData.name,
        cover: coverFromState,
        chainId: targetChainId,
      };

      // Prepare headers based on platform
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };

      // Only add Authorization header for web platform
      if (!isMiniApp && token) {
        headers.Authorization = `Bearer ${token}`;
      }

      const fetchOptions: RequestInit = {
        method: "PUT",
        headers,
        body: JSON.stringify({
          coinAddress: deployedAddress,
          metadata,
        }),
      };

      // Add credentials for Mini App
      if (isMiniApp) {
        fetchOptions.credentials = "include";
      }

      const response = await fetch(
        `${SERVER_URL}/api/music-generations/${musicGenerationId}/coin`,
        fetchOptions,
      );

      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new Error(
          text || `Backend update failed with status ${response.status}`,
        );
      }

      updateState({
        backendUpdated: true,
        isUpdatingBackend: false,
        lastBackendPayload: { coinAddress: deployedAddress, metadata },
      });
      console.log("🎯 Music generation updated with coin information");
      return true;
    } catch (error) {
      console.error("Error updating music generation:", error);
      updateState({
        isUpdatingBackend: false,
        backendUpdateError: (error as Error).message || "Unknown error",
        lastBackendPayload: {
          coinAddress: deployedAddress,
          metadata: {
            title: coinData.name,
            cover: state.lastImageIpfsUrl || null,
            chainId: targetChainId,
          },
        },
      });
      return false;
    }
  };

  const retryBackendUpdate = async () => {
    if (!state.deployedCoinAddress) return false;
    return await updateBackendWithCoinInfo(state.deployedCoinAddress);
  };

  // Automatically handle confirmation inside the hook so API is hit even if the caller forgets
  useEffect(() => {
    if (isConfirmed && receipt) {
      // Fire and forget
      handleTransactionConfirmation();
    }
  }, [isConfirmed, receipt]);

  // If we somehow have the deployed address but backend hasn't been updated yet, finalize it here
  useEffect(() => {
    if (
      musicGenerationId &&
      state.deployedCoinAddress &&
      !state.backendUpdated &&
      !backendUpdateInFlightRef.current
    ) {
      backendUpdateInFlightRef.current = true;
      updateBackendWithCoinInfo(state.deployedCoinAddress).finally(() => {
        backendUpdateInFlightRef.current = false;
      });
    }
  }, [musicGenerationId, state.deployedCoinAddress, state.backendUpdated]);

  return {
    // State
    coinData,
    setCoinData,
    state,
    initialPurchaseEnabled,
    setInitialPurchaseEnabled,
    initialPurchaseAmountEth,
    setInitialPurchaseAmountEth,

    // Actions
    prepareCoinCreation,
    createCoin,
    clearState,
    updateState,
    downloadMusicFile,
    generateSymbolFromName,
    retryBackendUpdate,

    // Wagmi state
    isConnected,
    isWriting,
    isConfirmed,
    receipt,

    // Handlers
    handleTransactionConfirmation,
  };
};
