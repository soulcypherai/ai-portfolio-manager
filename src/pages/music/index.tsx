import React, { useEffect, useMemo, useState } from "react";

import PageHeader from "@/layouts/pageHeader";
import { getPublicClient, getWalletClient } from "@/provider/viem";
import {
  convertIpfsToHttp,
  convertIpfsToHttpWithFallback,
  extractIpfsHash,
} from "@/utils/ipfs";
import { useOpenUrl } from "@coinbase/onchainkit/minikit";
import { useConnectModal } from "@rainbow-me/rainbowkit";
import { type TradeParameters, tradeCoin } from "@zoralabs/coins-sdk";
import { Loader2, Music, SkipBack, SkipForward } from "lucide-react";
import { IoPause, IoPlay } from "react-icons/io5";
import { useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { type Address, erc20Abi, parseEther, parseUnits } from "viem";
import { base } from "viem/chains";
import { useAccount, useSwitchChain } from "wagmi";

import { Button } from "@/components/ui/button";

interface MusicGeneration {
  id: string;
  user_id: string;
  avatar_id: string;
  session_id: string;
  generation_type: string;
  input_lyrics: string;
  input_genres: string[];
  input_audio_url: string | null;
  reference_audio_url: string | null;
  output_audio_url: string;
  fal_request_id: string;
  status: string;
  error_message: string | null;
  created_at: string;
  completed_at: string;
  updated_at: string;
  wallet_address: string | null;
  pfp_url: string | null;
  handle: string;
  avatar_name: string;
  avatar_image_url: string | null;
  coin_address: string;
  is_coined: boolean;
  metadata: {
    title: string;
    cover: string;
  };
}

const MusicPlayerPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [musicData, setMusicData] = useState<MusicGeneration | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const openUrl = useOpenUrl();
  const SERVER_URL = import.meta.env.VITE_SERVER_URL;

  const { address, chain, isConnected } = useAccount();
  const { switchChain } = useSwitchChain();
  const isDev = import.meta.env.MODE !== "production";
  const [tradeMode, setTradeMode] = useState<"buy" | "sell">("buy");
  const [tradeAmount, setTradeAmount] = useState<string>("0.001");
  const [slippage, setSlippage] = useState<number>(0.05);
  const [isTrading, setIsTrading] = useState<boolean>(false);

  const audioRef = React.useRef<HTMLAudioElement>(null);
  const [coverGatewayIndex, setCoverGatewayIndex] = useState<number>(0);

  const coverUrl = useMemo(() => {
    const raw = musicData?.metadata?.cover || "";
    if (!raw) return "";
    if (raw.startsWith("ipfs://")) {
      return convertIpfsToHttpWithFallback(raw, coverGatewayIndex);
    }
    // If it's already an HTTP URL, try to extract a hash and still use fallback gateways
    const hash = extractIpfsHash(raw);
    if (hash) {
      return convertIpfsToHttpWithFallback(`ipfs://${hash}`, coverGatewayIndex);
    }
    return raw;
  }, [musicData?.metadata?.cover, coverGatewayIndex]);

  useEffect(() => {
    if (id) {
      fetchMusicData();
    }
  }, [id]);

  const fetchMusicData = async () => {
    try {
      setLoading(true);
      const response = await fetch(`${SERVER_URL}/api/music-generations/${id}`);

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const result = await response.json();
      console.log("API Response:", result);

      // Handle the API response structure with success/data wrapper
      if (result.success && result.data) {
        console.log("Music Data:", result.data);
        setMusicData(result.data);
      } else {
        throw new Error("Invalid response format");
      }
    } catch (error) {
      console.error("Error fetching music data:", error);
      setError("Failed to load music");
    } finally {
      setLoading(false);
    }
  };

  const handlePlayPause = () => {
    if (audioRef.current) {
      if (isPlaying) {
        audioRef.current.pause();
      } else {
        audioRef.current.play();
      }
      setIsPlaying(!isPlaying);
    }
  };

  const handleTimeUpdate = () => {
    if (audioRef.current) {
      setCurrentTime(audioRef.current.currentTime);
    }
  };

  const handleLoadedMetadata = () => {
    if (audioRef.current) {
      setDuration(audioRef.current.duration);
    }
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const time = parseFloat(e.target.value);
    if (audioRef.current) {
      audioRef.current.currentTime = time;
      setCurrentTime(time);
    }
  };

  const handleSkip = (seconds: number) => {
    if (audioRef.current) {
      const newTime = Math.max(
        0,
        Math.min(audioRef.current.currentTime + seconds, duration),
      );
      audioRef.current.currentTime = newTime;
      setCurrentTime(newTime);
    }
  };

  const formatTime = (time: number) => {
    const minutes = Math.floor(time / 60);
    const seconds = Math.floor(time % 60);
    return `${minutes}:${seconds.toString().padStart(2, "0")}`;
  };

  // Prompt wallet to add the ERC20 so it appears in the UI after buy
  const addTokenToWallet = async () => {
    try {
      if (!window.ethereum || !musicData?.coin_address) return;
      const publicClient = getPublicClient();
      const [symbol, decimals] = await Promise.all([
        publicClient.readContract({
          address: musicData.coin_address as Address,
          abi: erc20Abi,
          functionName: "symbol",
        }) as Promise<string>,
        publicClient.readContract({
          address: musicData.coin_address as Address,
          abi: erc20Abi,
          functionName: "decimals",
        }) as Promise<number>,
      ]);
      await (window as any).ethereum.request({
        method: "wallet_watchAsset",
        params: {
          type: "ERC20",
          options: {
            address: musicData.coin_address,
            symbol,
            decimals: Number(decimals),
            image: convertIpfsToHttp(musicData.metadata?.cover || ""),
          },
        },
      });
    } catch {
      // Best-effort; ignore if wallet declines or doesn't support it
    }
  };

  const { openConnectModal } = useConnectModal();

  const handleTrade = async () => {
    try {
      if (!musicData?.coin_address) {
        toast.error("Coin address not available for this track");
        return;
      }

      // Require wallet connection
      if (!isConnected || !address) {
        toast.info("Connect your wallet to trade");
        openConnectModal?.();
        return;
      }

      // Basic input validation
      const amountFloat = Number(tradeAmount);
      if (!Number.isFinite(amountFloat) || amountFloat <= 0) {
        toast.error("Enter a valid amount greater than 0");
        return;
      }
      if (!(slippage >= 0 && slippage < 0.99)) {
        toast.error("Slippage must be between 0 and 0.99");
        return;
      }

      // Ensure Base network for trading per SDK support
      if (chain?.id !== base.id) {
        toast.info("Switching to Base… approve in your wallet");
        try {
          await switchChain({ chainId: base.id });
        } catch (e) {
          toast.error(
            "Network switch rejected/failed. Switch to Base and retry.",
          );
          return;
        }
      }

      setIsTrading(true);
      const walletClient = await getWalletClient();
      const publicClient = getPublicClient();

      let tradeParameters: TradeParameters;
      if (tradeMode === "buy") {
        tradeParameters = {
          sell: { type: "eth" },
          buy: { type: "erc20", address: musicData.coin_address as Address },
          amountIn: parseEther(tradeAmount || "0"),
          slippage,
          sender: address as Address,
        };
      } else {
        // Selling token → fetch decimals to parse amount correctly
        const decimals = await publicClient.readContract({
          address: musicData.coin_address as Address,
          abi: erc20Abi,
          functionName: "decimals",
        });
        tradeParameters = {
          sell: { type: "erc20", address: musicData.coin_address as Address },
          buy: { type: "eth" },
          amountIn: parseUnits(tradeAmount || "0", Number(decimals)),
          slippage,
          sender: address as Address,
        };
      }

      const receipt = await tradeCoin({
        tradeParameters,
        walletClient: walletClient as any,
        account: address as Address,
        publicClient: publicClient as any,
      });

      toast.success("Trade submitted", {
        description:
          (receipt as any)?.transactionHash || "Check wallet/activity",
      });

      // After a buy, prompt to add token to wallet UI
      if (tradeMode === "buy") {
        await addTokenToWallet();
      }
    } catch (e: any) {
      const message = e?.message || String(e) || "Trade failed";
      const lower = message.toLowerCase();
      if (e?.code === 4001 || lower.includes("user rejected")) {
        toast.error("Transaction rejected by user");
      } else if (
        lower.includes("insufficient output") ||
        lower.includes("exceeds maximum slippage") ||
        lower.includes("slippage")
      ) {
        toast.error("Slippage too low. Increase slippage or reduce amount.");
      } else if (lower.includes("insufficient funds")) {
        toast.error("Insufficient funds for value or gas.");
      } else if (lower.includes("chain") || lower.includes("network")) {
        toast.error("Wrong network. Please switch to Base and retry.");
      } else {
        toast.error(message);
      }
    } finally {
      setIsTrading(false);
    }
  };

  const handleBack = () => {
    navigate(-1);
  };

  if (loading) {
    return (
      <div className="flex min-h-full items-center justify-center overflow-hidden bg-black">
        <div className="flex flex-col items-center gap-4">
          <Loader2 className="h-8 w-8 animate-spin text-gray-400" />
          <p className="text-gray-400">Loading music preview.</p>
        </div>
      </div>
    );
  }

  if (error || !musicData) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-white">
        <div className="text-center">
          <p className="mb-4 text-red-600">{error || "Music not found"}</p>
          <Button onClick={handleBack} variant="outline">
            Go Back
          </Button>
        </div>
      </div>
    );
  }

  const storedChainId = Number((musicData as any)?.metadata?.chainId || 0);
  const isSepoliaRecord =
    storedChainId === base.id ? false : storedChainId === 84532; // 84532 = baseSepolia

  return (
    <div className="flex h-full flex-col justify-center bg-black">
      <PageHeader pageName="Music" />

      {/* Main Content - Centered */}
      <div className="h-full overflow-y-auto px-8 py-4">
        <div className="flex w-full items-center justify-center">
          <div className="min-h-full w-full max-w-sm">
            {/* Cover Image */}
            <div className="mb-6 flex aspect-square w-full items-center justify-center overflow-hidden rounded-lg bg-black">
              {musicData.metadata.cover ? (
                <img
                  src={coverUrl}
                  alt={musicData.metadata.title}
                  className="h-full w-full text-gray-400"
                  loading="lazy"
                  decoding="async"
                  onError={() =>
                    setCoverGatewayIndex((idx) => (idx < 3 ? idx + 1 : idx))
                  }
                />
              ) : (
                <Music className="h-16 w-16 text-gray-400" />
              )}
            </div>

            {/* Title */}
            <h1 className="text-center text-xl font-semibold text-white">
              {musicData.metadata.title}
            </h1>

            {/* User Handle */}
            <div className="mb-5 flex items-center justify-center gap-2">
              <span className="text-gray-400">@{musicData.handle}</span>
            </div>

            {/* Audio Player */}
            <div className="space-y-4">
              <audio
                ref={audioRef}
                src={musicData.output_audio_url}
                onTimeUpdate={handleTimeUpdate}
                onLoadedMetadata={handleLoadedMetadata}
                onEnded={() => setIsPlaying(false)}
                onError={(e) => console.error("Audio error:", e)}
                onLoadStart={() => console.log("Audio loading started")}
                onCanPlay={() => console.log("Audio can play")}
              />

              {/* Progress Bar */}
              <div className="space-y-2">
                <input
                  type="range"
                  min="0"
                  max={duration || 0}
                  value={currentTime}
                  onChange={handleSeek}
                  className="slider h-2 w-full cursor-pointer appearance-none rounded-lg bg-gray-700"
                  style={{
                    background: `linear-gradient(to right, #e5e7eb 0%, #e5e7eb ${(currentTime / (duration || 1)) * 100}%, #374151 ${(currentTime / (duration || 1)) * 100}%, #374151 100%)`,
                  }}
                />
                <div className="flex justify-between text-xs text-gray-400">
                  <span>{formatTime(currentTime)}</span>
                  <span>{formatTime(duration)}</span>
                </div>
              </div>

              {/* Controls */}
              <div className="flex items-center justify-center gap-4">
                <Button
                  onClick={() => handleSkip(-5)}
                  variant="outline"
                  size="sm"
                  className="h-10 w-10 rounded-full border-gray-600 p-0 text-gray-300 hover:bg-gray-800 hover:text-white"
                >
                  <SkipBack className="h-4 w-4" />
                </Button>

                <button
                  onClick={handlePlayPause}
                  className="bg-accent flex h-16 w-16 items-center justify-center rounded-full !p-0"
                >
                  {isPlaying ? (
                    <IoPause size={"23px"} color="black" />
                  ) : (
                    <IoPlay
                      size={"23px"}
                      color="black"
                      className="translate-x-0.5"
                    />
                  )}
                </button>

                <Button
                  onClick={() => handleSkip(5)}
                  variant="outline"
                  size="sm"
                  className="h-10 w-10 rounded-full border-gray-600 p-0 text-gray-300 hover:bg-gray-800 hover:text-white"
                >
                  <SkipForward className="h-4 w-4" />
                </Button>
              </div>
            </div>

            {/* Trade Controls */}
            <div className="mt-6 space-y-3">
              {isSepoliaRecord ? (
                <>
                  <button
                    onClick={() =>
                      openUrl(
                        `https://base-sepolia.blockscout.com/token/${musicData.coin_address}`,
                      )
                    }
                    className="mt-2 w-full cursor-pointer rounded-md border border-gray-700 py-2 text-sm font-medium text-white hover:bg-gray-900"
                  >
                    View on Explorer
                  </button>
                  <p className="text-center text-xs text-gray-400">
                    This coin is on Base Sepolia (testnet) and is not tradable.
                  </p>
                </>
              ) : (
                <>
                  <div className="flex items-center justify-center gap-2">
                    <button
                      onClick={() => setTradeMode("buy")}
                      className={`rounded-md px-3 py-1 text-sm ${
                        tradeMode === "buy"
                          ? "bg-white text-black"
                          : "bg-gray-800 text-gray-300"
                      }`}
                    >
                      Buy
                    </button>
                    <button
                      onClick={() => setTradeMode("sell")}
                      className={`rounded-md px-3 py-1 text-sm ${
                        tradeMode === "sell"
                          ? "bg-white text-black"
                          : "bg-gray-800 text-gray-300"
                      }`}
                    >
                      Sell
                    </button>
                  </div>

                  <div className="space-y-1">
                    <label className="block text-xs text-gray-400">
                      {tradeMode === "buy" ? "Amount (ETH)" : "Amount (Token)"}
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="0.0001"
                      value={tradeAmount}
                      onChange={(e) => setTradeAmount(e.target.value)}
                      className="w-full rounded-md border border-gray-700 bg-black px-3 py-2 text-white focus:ring-2 focus:ring-gray-600 focus:outline-none"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block text-xs text-gray-400">
                      Slippage (0 - 0.99)
                    </label>
                    <input
                      type="number"
                      min="0"
                      max="0.99"
                      step="0.01"
                      value={slippage}
                      onChange={(e) =>
                        setSlippage(
                          Math.max(
                            0,
                            Math.min(0.99, Number(e.target.value) || 0),
                          ),
                        )
                      }
                      className="w-full rounded-md border border-gray-700 bg-black px-3 py-2 text-white focus:ring-2 focus:ring-gray-600 focus:outline-none"
                    />
                  </div>

                  <button
                    onClick={() => {
                      if (!isConnected) return openConnectModal?.();
                      return handleTrade();
                    }}
                    disabled={isTrading}
                    className="bg-accent mt-2 w-full cursor-pointer rounded-md py-2 text-2xl font-semibold text-black transition-all duration-300 active:scale-95 disabled:opacity-60"
                  >
                    {isTrading ? (
                      <span className="inline-flex items-center gap-2 text-base">
                        <Loader2 className="h-4 w-4 animate-spin" /> Processing…
                      </span>
                    ) : !isConnected ? (
                      <>Connect Wallet</>
                    ) : (
                      <>{tradeMode === "buy" ? "Buy" : "Sell"}</>
                    )}
                  </button>

                  {(isDev || chain?.id !== base.id) && (
                    <button
                      onClick={() =>
                        openUrl(
                          chain?.id === base.id
                            ? `https://basescan.org/token/${musicData.coin_address}`
                            : `https://base-sepolia.blockscout.com/token/${musicData.coin_address}`,
                        )
                      }
                      className="mt-2 w-full cursor-pointer rounded-md border border-gray-700 py-2 text-sm font-medium text-white hover:bg-gray-900"
                    >
                      View on Explorer
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      <style>{`
        .slider::-webkit-slider-thumb {
          appearance: none;
          height: 16px;
          width: 16px;
          border-radius: 50%;
          background: #e5e7eb;
          cursor: pointer;
        }
        .slider::-moz-range-thumb {
          height: 16px;
          width: 16px;
          border-radius: 50%;
          background: #e5e7eb;
          cursor: pointer;
          border: none;
        }
      `}</style>
    </div>
  );
};

export default MusicPlayerPage;
