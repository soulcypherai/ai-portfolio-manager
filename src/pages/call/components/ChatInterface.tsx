import { useEffect, useRef, useState } from "react";

import { useAuth } from "@/contexts/AuthContext";
import {
  useAvatarChatState,
  useSharedAvatarChat,
} from "@/contexts/AvatarChatContext";
import { logError } from "@/lib/errorLogger";
import { musicLabService } from "@/services/MusicLabService";
import { useDispatch, useSelector } from "@/store";
import {
  addChatMessage,
  loadChatHistory,
  toggleMusicLabOpen,
} from "@/store/slices/session";
import { IoMusicalNotes } from "react-icons/io5";
import {
  MdOutlineFileDownload,
  MdOutlinePauseCircleFilled,
  MdOutlinePlayCircleFilled,
} from "react-icons/md";
import { useParams } from "react-router-dom";

import CollectibleModal from "@/components/modals/CollectibleModal";
import ImageModal from "@/components/ui/image-modal";

import type { ChatMessage } from "@/types/slices";

const ChatInterface = () => {
  const [inputValue, setInputValue] = useState("");
  const [isThinking, setIsThinking] = useState(false);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [selectedImage, setSelectedImage] = useState<{
    url: string;
    description?: string;
  } | null>(null);
  const [showCollectibleModal, setShowCollectibleModal] = useState(false);
  const [selectedMusicMessage, setSelectedMusicMessage] =
    useState<ChatMessage | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const { slug } = useParams();
  const personas = useSelector((state) => state.app.personas);
  const currentPersona = personas.find((p) => p.slug === slug);
  const avatarId = currentPersona?.id;
  const { service } = useSharedAvatarChat();
  const { getToken,isMiniApp  } = useAuth();
  const dispatch = useDispatch();
  const chatMessages = useSelector((state) => state.session.chatMessages);
  const { audioPlaying } = useAvatarChatState();

  // Auto-scroll to bottom when new messages arrive
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chatMessages]);

  // Focus input when chat opens
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Fetch conversation history when component mounts
  useEffect(() => {
    console.log("[ChatHistory] useEffect triggered with:", {
      avatarId,
      historyLoaded,
      isLoadingHistory,
      chatMessagesLength: chatMessages.length,
    });

    const fetchConversationHistory = async () => {
      if (
        !avatarId ||
        historyLoaded ||
        isLoadingHistory ||
        chatMessages.length > 0
      ) {
        console.log("[ChatHistory] Skipping fetch due to conditions:", {
          noAvatarId: !avatarId,
          alreadyLoaded: historyLoaded,
          currentlyLoading: isLoadingHistory,
          existingMessages: chatMessages.length,
        });
        return;
      }

      setIsLoadingHistory(true);
      try {
        const serverUrl =
          import.meta.env.VITE_SERVER_URL || "http://localhost:3005";
        const token = getToken();

        console.log("[ChatHistory] Starting fetch...", {
          avatarId,
          serverUrl,
          hasToken: !!token,
        });

        if (!token) {
          console.warn("[ChatHistory] No auth token found");
          console.log({ token });
          return;
        }

        const url = `${serverUrl}/api/auth/conversation-history/${avatarId}?limit=200&days=7`;
        console.log("[ChatHistory] Fetching from:", url);

        const response = await fetch(url, {
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          credentials: "include",
        });

        console.log("[ChatHistory] Response status:", response.status);

        if (!response.ok) {
          const errorText = await response.text();
          logError("[ChatHistory] Error response", new Error(errorText), {
            section: "chat_interface",
          });
          throw new Error(
            `Failed to fetch conversation history: ${response.status} - ${errorText}`,
          );
        }

        const data = await response.json();
        console.log("[ChatHistory] Response data:", data);

        if (data.success && data.messages && data.messages.length > 0) {
          console.log(
            "[ChatHistory] Loaded",
            data.messages.length,
            "historical messages",
          );

          // Add separator after historical messages
          const messagesWithSeparator = [
            ...data.messages,
            {
              id: "session-separator",
              text: "",
              sender: "separator" as const,
              timestamp: Date.now(),
            },
          ];

          dispatch(loadChatHistory(messagesWithSeparator));
        } else {
          console.log("[ChatHistory] No previous conversation history found");
        }

        setHistoryLoaded(true);
      } catch (error) {
        logError("[ChatHistory] Error fetching conversation history", error, {
          section: "chat_interface",
        });
      } finally {
        setIsLoadingHistory(false);
      }
    };

    fetchConversationHistory();
  }, [avatarId, historyLoaded, isLoadingHistory, chatMessages.length]);

  // Listen for thinking state changes only (messages are handled at CallPage level)
  useEffect(() => {
    const socket = service.socket;
    if (!socket) return;

    const handleLLMStart = () => {
      setIsThinking(true);
    };

    const handleLLMComplete = () => {
      setIsThinking(false);
    };

    const handleLLMError = () => {
      setIsThinking(false);
    };

    socket.on("llm_response_start", handleLLMStart);
    socket.on("llm_response_complete", handleLLMComplete);
    socket.on("llm_response_error", handleLLMError);

    return () => {
      socket.off("llm_response_start", handleLLMStart);
      socket.off("llm_response_complete", handleLLMComplete);
      socket.off("llm_response_error", handleLLMError);
    };
  }, [service.socket]);

  // Setup Music Lab service for music generation events
  useEffect(() => {
    // Set up token getter for MusicLabService
    musicLabService.setTokenGetter(getToken);

    // Only connect if user is authenticated
    if (!musicLabService.isAuthenticated()) {
      console.warn(
        "[ChatInterface] User not authenticated, skipping music lab connection",
      );
      return;
    }

    // Connect to music lab namespace
    musicLabService.connect();

    // Generate a session ID based on current user and avatar
    const sessionId = `${Date.now()}-${avatarId}`;

    // Join session room once connected
    const handleConnected = () => {
      musicLabService.joinSession(sessionId);
    };

    const handleConnectError = (error: Error) => {
      console.warn(
        "[ChatInterface] Music lab connection failed:",
        error.message,
      );
      // Don't show error to user for music lab - it's not critical for chat functionality
    };

    const handleMusicGenerationCompleted = (data: any) => {
      console.log("[ChatInterface] Music generation completed:", data);

      // This is now handled through the main LLM response system
      // No longer needed as a separate event handler
    };

    const handleMusicGenerationFailed = (data: any) => {
      console.log("[ChatInterface] Music generation failed:", data);

      const errorMessage: ChatMessage = {
        id: `music-error-${Date.now()}`,
        text: `Sorry, I couldn't generate the track. ${data.error}`,
        sender: "avatar",
        timestamp: Date.now(),
      };
      dispatch(addChatMessage(errorMessage));
    };

    // Set up event listeners
    if (musicLabService.connected) {
      handleConnected();
    } else {
      musicLabService.on("connected", handleConnected);
    }

    musicLabService.on("connect_error", handleConnectError);
    musicLabService.on(
      "music_generation_completed",
      handleMusicGenerationCompleted,
    );
    musicLabService.on("music_generation_failed", handleMusicGenerationFailed);

    // Cleanup on unmount
    return () => {
      musicLabService.off("connected", handleConnected);
      musicLabService.off("connect_error", handleConnectError);
      musicLabService.off(
        "music_generation_completed",
        handleMusicGenerationCompleted,
      );
      musicLabService.off(
        "music_generation_failed",
        handleMusicGenerationFailed,
      );
      musicLabService.leaveSession();
      musicLabService.disconnect();
    };
  }, [avatarId, dispatch]);

  const handleSendMessage = () => {
    if (!inputValue.trim()) return;

    const messageText = inputValue.trim();
    // Send message - backend will include last captured image if available
    service.sendTextMessage(messageText);

    // User message will be added by CallPage when it receives transcription_final event

    // Clear input
    setInputValue("");
  };

  const handleKeyPress = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  // Open Music Lab via attachment icon
  const handleOpenMusicLab = () => {
    dispatch(toggleMusicLabOpen(true));
  };

  const handleDownloadGeneratedMusic = async (message: ChatMessage) => {
    try {
      if (!message.musicData || !message.musicData.audioUrl) {
        console.error("No music data or audio URL available for download.");
        return;
      }
      const response = await fetch(message.musicData.audioUrl, {
        mode: "cors",
      });

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = message.musicData.title?.replace(/\s+/g, "_") + ".mp3";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
    } catch (err) {
      console.error("Download failed:", err);
    }
  };

  const handleCreateCollectible = (message: ChatMessage) => {
    setSelectedMusicMessage(message);
    setShowCollectibleModal(true);
  };

  const formatTime = (timestamp: number) => {
    const date = new Date(timestamp);
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  };

  return (
    <div className="absolute right-0 left-0 flex h-full w-full flex-col bg-black/90 pb-21 backdrop-blur-sm">
      {/* Header */}
      <div className="border-b border-white/20 p-4">
        <h3 className="text-lg font-semibold text-white">Chat</h3>
        <p className="text-sm text-gray-400">
          Type your message to continue the conversation
        </p>
      </div>

      {/* Messages Area */}
      <div className="flex flex-1 flex-col space-y-3 overflow-x-hidden p-4">
        {isLoadingHistory ? (
          <div className="flex h-full items-center justify-center text-sm text-gray-400">
            <div className="flex flex-col items-center gap-3">
              <div className="h-6 w-6 animate-spin rounded-full border-2 border-white/30 border-t-white"></div>
              <div>Loading conversation history...</div>
            </div>
          </div>
        ) : chatMessages.length === 0 ? (
          <div className="flex h-full items-center justify-center text-sm text-gray-400">
            {historyLoaded
              ? "Start typing to begin the conversation..."
              : "No previous conversations found. Start typing to begin..."}
          </div>
        ) : (
          chatMessages.map((message) => {
            if (message.sender === "separator") {
              return (
                <div
                  key={message.id}
                  className="my-4 flex items-center justify-center"
                >
                  <div className="flex w-full items-center">
                    <div className="h-px flex-1 bg-white/20"></div>
                    <div className="bg-black px-3 text-xs text-white/50">
                      Current Session
                    </div>
                    <div className="h-px flex-1 bg-white/20"></div>
                  </div>
                </div>
              );
            }

            // Special rendering for music messages
            if (message.type === "music_result" && message.musicData) {
              return (
                <div key={message.id} className="flex justify-start">
                  <div className="max-w-[80%] rounded-lg border border-white/20 bg-white/10 px-3 py-2 text-white">
                    {/* Play on avatar button */}
                    {message.musicData.audioUrl && (
                      <div className="mb-2 overflow-hidden rounded-lg border border-white/20 bg-white/10 px-4 pt-2">
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="text-lg">🎵</span>
                            <span className="text-sm font-medium">
                              {message.musicData.title}
                            </span>
                          </div>
                          <button
                            onClick={() =>
                              handleDownloadGeneratedMusic(message)
                            }
                            className="text-accent flex items-center gap-1 hover:opacity-80"
                          >
                            <MdOutlineFileDownload />
                            <span className="text-xs underline underline-offset-2">
                              Download
                            </span>
                          </button>
                        </div>
                        {/*Play/Pause Music*/}
                        <div className="flex justify-center pt-2 pb-3.5">
                          <button
                            onClick={() => {
                              if (audioPlaying) {
                                service.stopExternalPlayback?.();
                              } else {
                                service.playExternalTrack?.(
                                  message.musicData!.audioUrl!,
                                );
                              }
                            }}
                            className=""
                          >
                            {audioPlaying ? (
                              <MdOutlinePauseCircleFilled size={"40px"} />
                            ) : (
                              <MdOutlinePlayCircleFilled size={"40px"} />
                            )}
                          </button>
                        </div>
                      </div>
                    )}

                    {message.musicData.lyrics && (
                      <div className="mb-1 text-xs text-white/70">
                        <strong>Lyrics:</strong> {message.musicData.lyrics}
                      </div>
                    )}

                    {message.musicData.genres &&
                      message.musicData.genres.length > 0 && (
                        <div className="mb-1 text-xs text-white/70">
                          <strong>Genres:</strong>{" "}
                          {message.musicData.genres.join(", ")}
                        </div>
                      )}

                    {/* Full-width Tokenize Music button */}
                    {isMiniApp && <button
                      onClick={() => handleCreateCollectible(message)}
                      className="bg-accent mt-2 mb-0.5 w-full cursor-pointer rounded-md py-2 text-center font-semibold text-black transition-all duration-200 active:scale-95"
                    >
                      Tokenize Music
                    </button>}
                  </div>
                </div>
              );
            }

            // Special rendering for music/style generation status
            if (
              (message.type === "music_generation" &&
                message.musicData?.status === "generating") ||
              (message.type === "style_generation" &&
                message.imageData?.status === "generating")
            ) {
              return (
                <div key={message.id} className="flex justify-start">
                  <div className="max-w-[80%] rounded-lg border border-white/20 bg-white/10 px-3 py-2 text-white">
                    <p className="text-sm whitespace-pre-wrap">
                      {message.text}
                    </p>
                    <div className="mt-2 flex items-center gap-2 text-xs text-white/70">
                      <div className="h-3 w-3 animate-spin rounded-full border-2 border-white/30 border-t-white"></div>
                      <span>
                        {message.type === "music_generation"
                          ? "Generating music..."
                          : "Generating style suggestion..."}
                      </span>
                    </div>
                    <span className="mt-1 block text-xs text-white/50">
                      {formatTime(message.timestamp)}
                    </span>
                  </div>
                </div>
              );
            }

            // Special rendering for image messages
            if (message.type === "image" && message.imageData) {
              return (
                <div
                  key={message.id}
                  className={`flex ${message.sender === "user" ? "justify-end" : "justify-start"}`}
                >
                  <div
                    className={`max-w-[80%] rounded-lg px-3 py-2 ${
                      message.sender === "user"
                        ? "bg-accent"
                        : "border border-white/20 bg-white/10"
                    }`}
                  >
                    <div
                      className="cursor-pointer overflow-hidden rounded-lg transition-opacity hover:opacity-90"
                      onClick={() =>
                        setSelectedImage({
                          url: message.imageData!.url,
                          description: message.imageData!.description,
                        })
                      }
                    >
                      <img
                        src={message.imageData.url}
                        alt="Shared image"
                        className="max-h-48 w-full object-contain"
                      />
                    </div>
                    {message.imageData.description && (
                      <p
                        className={`mt-2 text-sm ${
                          message.sender === "user"
                            ? "text-black"
                            : "text-white"
                        }`}
                      >
                        {message.imageData.description}
                      </p>
                    )}
                    <span
                      className={`text-xs ${
                        message.sender === "user"
                          ? "text-black/70"
                          : "text-white/50"
                      } mt-1 block`}
                    >
                      {formatTime(message.timestamp)}
                    </span>
                  </div>
                </div>
              );
            }

            return (
              <div
                key={message.id}
                className={`flex ${message.sender === "user" ? "justify-end" : "justify-start"}`}
              >
                <div
                  className={`max-w-[80%] rounded-lg px-3 py-2 ${
                    message.sender === "user"
                      ? "bg-accent text-black"
                      : "border border-white/20 bg-white/10 text-white"
                  }`}
                >
                  <p className="text-sm whitespace-pre-wrap">{message.text}</p>
                  <span
                    className={`text-xs ${
                      message.sender === "user"
                        ? "text-black/70"
                        : "text-white/50"
                    } mt-1 block`}
                  >
                    {formatTime(message.timestamp)}
                  </span>
                </div>
              </div>
            );
          })
        )}

        {/* Thinking indicator */}
        {isThinking && (
          <div className="flex justify-start">
            <div className="rounded-lg border border-white/20 bg-white/10 px-3 py-2 text-white">
              <div className="flex items-center space-x-1">
                <div className="flex space-x-1">
                  <div className="h-2 w-2 animate-bounce rounded-full bg-white/60"></div>
                  <div
                    className="h-2 w-2 animate-bounce rounded-full bg-white/60"
                    style={{ animationDelay: "0.1s" }}
                  ></div>
                  <div
                    className="h-2 w-2 animate-bounce rounded-full bg-white/60"
                    style={{ animationDelay: "0.2s" }}
                  ></div>
                </div>
                <span className="ml-2 text-xs text-white/70">thinking...</span>
              </div>
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Input Area - Fixed at bottom */}
      <div className="w-full border-t border-white/20 bg-black/90 p-4 backdrop-blur-sm">
        <div className="flex w-full gap-2">
          {/* Attachment / Music Lab button */}
          {currentPersona?.category === "producer" && (
            <button
              onClick={handleOpenMusicLab}
              className="border-border flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border bg-white/10 hover:bg-white/20"
            >
              <IoMusicalNotes size={18} color="white" />
            </button>
          )}
          <input
            ref={inputRef}
            type="text"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            onKeyPress={handleKeyPress}
            placeholder="Type your message..."
            className="focus:ring-accent w-full rounded-lg border border-white/20 bg-white/10 px-3 py-2 text-white placeholder-white/50 focus:border-transparent focus:ring-2 focus:outline-none"
            disabled={isThinking}
          />
          <button
            onClick={handleSendMessage}
            disabled={!inputValue.trim() || isThinking}
            className="bg-accent hover:bg-accent/80 disabled:bg-accent/50 rounded-lg px-4 py-2 font-medium text-black transition-colors disabled:cursor-not-allowed"
          >
            Send
          </button>
        </div>
      </div>

      {/* Image Modal */}
      <ImageModal
        isOpen={!!selectedImage}
        onClose={() => setSelectedImage(null)}
        imageUrl={selectedImage?.url || ""}
        description={selectedImage?.description}
      />

      {/* Collectible Modal */}
      <CollectibleModal
        isOpen={showCollectibleModal && Boolean(isMiniApp)}
        onClose={() => {
          setShowCollectibleModal(false);
          setSelectedMusicMessage(null);
        }}
        musicData={selectedMusicMessage}
      />
    </div>
  );
};

export default ChatInterface;
