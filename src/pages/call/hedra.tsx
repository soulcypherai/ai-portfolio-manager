import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Room } from "livekit-client";
import { createLocalVideoTrack, LocalVideoTrack } from "livekit-client";

import { useAuth } from "@/contexts/AuthContext";
import { VisionCaptureProvider } from "@/contexts/VisionCaptureContext";
import { useAvatarChatState } from "@/contexts/AvatarChatContext";
import { logError } from "@/lib/errorLogger";
import { cn } from "@/lib/utils";
import { avatarChatService } from "@/services/AvatarChatService";
import { dispatch, useSelector } from "@/store";
import { setPersonas } from "@/store/slices/app";
import { setBuyCreditModal, setSessionEndModal } from "@/store/slices/modal";
import {
  addChatMessage,
  clearChatMessages,
  toggleCameraForCall,
  toggleSessionEnded,
} from "@/store/slices/session";

import SessionEndDrawer from "@/components/drawers/sessionEnd";
import { TrendingTokensModal } from "@/components/modals/TrendingTokensModal";
import { useCreditsValidation } from "@/hooks/useCreditsValidation";
import type { ChatMessage } from "@/types/slices";

import CallEndScreen from "./components/callEndScreen";
import ControlBar from "./components/controlBar";
import UserScreen from "./components/userScreen";

const API_URL = import.meta.env.VITE_SERVER_URL || "http://localhost:3005";

type ScreenType = "agent" | "user";

/**
 * Hedra-specific Call Page
 * Simplified version optimized for Hedra avatars with the same UI as original
 */
const HedraCallPage = () => {
  const { slug } = useParams();
  const { user, isAuthenticated, isLoading } = useAuth();
  const navigate = useNavigate();
  const userVideoRef = useRef<HTMLVideoElement>(null);
  const videoTrackRef = useRef<LocalVideoTrack | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  
  // LiveKit/Hedra specific refs
  const roomRef = useRef<Room | null>(null);
  const hasInitializedRef = useRef(false);
  const hedraVideoElementRef = useRef<HTMLVideoElement | null>(null);
  const hedraAudioElementsRef = useRef<HTMLAudioElement[]>([]);
  const hedraVideoContainerRef = useRef<HTMLDivElement>(null);
  
  // Redux state
  const isCameraOn = useSelector((state) => state.session.isCameraOn);
  const selectedVideoDeviceId = useSelector((state) => state.session.selectedVideoDeviceId);
  const isChatOpen = useSelector((state) => state.session.isChatOpen);
  const isSessionEnded = useSelector((state) => state.session.isSessionEnded);
  const isMusicLabOpen = useSelector((state) => state.session.isMusicLabOpen);
  const personas = useSelector((state) => state.app.personas);
  
  // Local state
  const [callStartTime] = useState(Date.now());
  const [timeRemaining, setTimeRemaining] = useState(15 * 60);
  const [creditBasedTimeRemaining, setCreditBasedTimeRemaining] = useState<number | null>(null);
  const [facingMode, setFacingMode] = useState<"user" | "environment">("user");
  const [personasLoading, setPersonasLoading] = useState(false);
  const [showStyleNotification, setShowStyleNotification] = useState(false);
  const [trendingTokensModal, setTrendingTokensModal] = useState<{
    isOpen: boolean;
    tokens: any[];
    timestamp: string;
  }>({
    isOpen: false,
    tokens: [],
    timestamp: ''
  });
  const [focusedScreen, setFocusedScreen] = useState<ScreenType | null>(null);
  const [connectionStatus, setConnectionStatus] = useState("Initializing...");
  const [isHedraConnected, setIsHedraConnected] = useState(false);
  
  // Get avatar info
  const currentPersona = personas.find((p) => p.slug === slug);
  const avatarId = currentPersona?.id || null;
  const avatarName = currentPersona?.name || "AI Assistant";
  const perMinuteCost = currentPersona?.pricing_per_min || 10;
  
  // Get conversation state for status overlay
  const { conversationState } = useAvatarChatState();
  
  // Camera cleanup
  const cleanupCamera = useCallback(async () => {
    console.log("[HedraCallPage] Starting camera cleanup");
    try {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(track => track.stop());
        streamRef.current = null;
      }
      if (videoTrackRef.current) {
        await videoTrackRef.current.stop();
        videoTrackRef.current = null;
      }
      const videoEl = userVideoRef.current;
      if (videoEl) {
        if (videoEl.srcObject) {
          videoEl.srcObject = null;
        }
        videoEl.pause();
        videoEl.load();
      }
    } catch (error) {
      console.error("[HedraCallPage] Error during camera cleanup:", error);
    }
  }, []);
  
  // Stable close handler for trending tokens modal
  const handleTrendingTokensClose = useCallback(() => {
    setTrendingTokensModal(prev => ({ ...prev, isOpen: false }));
  }, []);
  
  // Handle screen focus
  const handleScreenClick = (screen: ScreenType) => {
    if (focusedScreen === screen || isChatOpen || isMusicLabOpen) {
      return;
    }
    setFocusedScreen(focusedScreen ? null : screen);
  };
  
  // Load personas if needed
  useEffect(() => {
    const loadPersonasIfNeeded = async () => {
      if (personas.length === 0 && !personasLoading) {
        setPersonasLoading(true);
        try {
          const response = await fetch(`${API_URL}/api/auth/personas`);
          const data = await response.json();
          dispatch(setPersonas(data.personas || []));
        } catch (error) {
          logError("Failed to fetch personas in Hedra call page", error, {
            section: "hedra_call_page",
          });
        } finally {
          setPersonasLoading(false);
        }
      }
    };
    loadPersonasIfNeeded();
  }, [personas.length, personasLoading]);
  
  // Credit validation
  const { isValidating, isValid, error, result } = useCreditsValidation(
    avatarId || "",
    user?.id || null,
  );
  
  // Set credit-based time
  useEffect(() => {
    if (result && result.currentBalance !== undefined) {
      const minutesRemaining = Math.floor(result.currentBalance / perMinuteCost);
      setCreditBasedTimeRemaining(minutesRemaining * 60);
    }
  }, [result, perMinuteCost]);
  
  // Camera setup (same as original)
  useEffect(() => {
    const setupCamera = async () => {
      if (isCameraOn && userVideoRef.current) {
        try {
          await cleanupCamera();
          
          const stream = await navigator.mediaDevices.getUserMedia({
            video: {
              deviceId: selectedVideoDeviceId && selectedVideoDeviceId !== 'default' 
                ? { exact: selectedVideoDeviceId }
                : undefined,
              facingMode,
              width: { ideal: 640 },
              height: { ideal: 480 },
              frameRate: { ideal: 30, max: 30 },
            },
            audio: false,
          });
          
          streamRef.current = stream;
          
          if (userVideoRef.current) {
            userVideoRef.current.srcObject = stream;
            console.log("[HedraCallPage] Native camera stream attached");
          }
          
          // Publish to LiveKit if connected
          if (roomRef.current && roomRef.current.state === 'connected') {
            try {
              const videoTrack = await createLocalVideoTrack({
                deviceId: selectedVideoDeviceId && selectedVideoDeviceId !== 'default' 
                  ? selectedVideoDeviceId 
                  : undefined,
                facingMode,
                resolution: {
                  width: 640,
                  height: 480,
                  frameRate: 20,
                },
              });
              
              videoTrackRef.current = videoTrack;
              
              const publishOptions = {
                simulcast: false,
                videoEncoding: {
                  maxBitrate: 800_000,
                  maxFramerate: 20,
                },
              } as const;
              
              await roomRef.current.localParticipant.publishTrack(videoTrack, publishOptions);
              console.log("[HedraCallPage] Published video track to LiveKit");
            } catch (publishError) {
              console.error("[HedraCallPage] Failed to publish LiveKit track:", publishError);
            }
          }
        } catch (error) {
          logError("[HedraCallPage] Error accessing camera", error, {
            section: "hedra_call",
          });
          dispatch(toggleCameraForCall(false));
        }
      } else if (!isCameraOn) {
        if (videoTrackRef.current && roomRef.current) {
          try {
            roomRef.current.localParticipant.unpublishTrack(videoTrackRef.current);
            console.log("[HedraCallPage] Unpublished video track");
          } catch (unpublishError) {
            console.error("[HedraCallPage] Failed to unpublish:", unpublishError);
          }
        }
        await cleanupCamera();
      }
    };

    setupCamera();

    return () => {
      cleanupCamera();
    };
  }, [isCameraOn, cleanupCamera, facingMode, selectedVideoDeviceId]);
  
  // Main Hedra session initialization
  useEffect(() => {
    if (
      !isAuthenticated ||
      !user ||
      isValidating ||
      isValid !== true ||
      personasLoading ||
      !avatarId ||
      hasInitializedRef.current
    ) {
      return;
    }
    
    // Mark as initialized immediately to prevent multiple attempts
    hasInitializedRef.current = true;
    
    console.log('[HedraCallPage] Initializing Hedra session:', {
      avatarId,
      userId: user.id,
    });
    
    dispatch(toggleSessionEnded(false));
    
    const initializeHedraSession = async () => {
      try {
        setConnectionStatus("Initializing Hedra session...");
        
        // Initialize the avatar chat session
        await avatarChatService.initializeSession({
          avatarId,
          userId: user.id,
        });
        
        // Listen for session ready
        const handleSessionReady = async (data: any) => {
          console.log("[HedraCallPage] Session ready:", data);
          
          if (!data.token || !data.roomName) {
            console.error("[HedraCallPage] Missing token or roomName");
            return;
          }
          
          setConnectionStatus("Connecting to Hedra avatar...");
          
          // Create and connect to LiveKit room
          if (!roomRef.current) {
            const room = new Room();
            roomRef.current = room;
            
            const wsUrl = data.wsUrl || import.meta.env.VITE_LIVEKIT_URL || 'wss://aishark-fnmrjz5d.livekit.cloud';
            
            try {
              console.log("[HedraCallPage] Connecting to LiveKit:", wsUrl);
              await room.connect(wsUrl, data.token);
              
              console.log("[HedraCallPage] Connected to LiveKit room");
              setConnectionStatus("Connected to Hedra");
              setIsHedraConnected(true);
              
              // Start microphone for transcription
              await startMicrophoneStreaming();
              
              // Now start the transcription service after microphone is ready
              console.log("[HedraCallPage] Starting transcription service");
              if (avatarChatService.socket) {
                avatarChatService.socket.emit("start_transcription", {
                  avatarId,
                  callSessionId: data.sessionId || avatarChatService.getState().sessionId
                });
              }
              
              // Generate avatar intro once connected
              console.log("[HedraCallPage] Generating avatar intro");
              if (avatarChatService.socket) {
                avatarChatService.socket.emit("generate_avatar_intro", {
                  avatarId,
                  userId: user.id
                });
              }
              
              // Handle track subscriptions
              room.on("trackSubscribed", (track, _publication, participant) => {
                console.log("[HedraCallPage] Track subscribed:", track.kind, participant.identity);
                
                if (participant.identity.includes("agent")) {
                  if (track.kind === "video") {
                    const videoElement = track.attach();
                    videoElement.style.width = "100%";
                    videoElement.style.height = "100%";
                    videoElement.style.objectFit = "cover";
                    hedraVideoElementRef.current = videoElement as HTMLVideoElement;
                    
                    // Attach to container
                    if (hedraVideoContainerRef.current) {
                      hedraVideoContainerRef.current.innerHTML = "";
                      hedraVideoContainerRef.current.appendChild(videoElement);
                    }
                  } else if (track.kind === "audio") {
                    const audioElement = track.attach();
                    audioElement.style.display = "none";
                    document.body.appendChild(audioElement);
                    hedraAudioElementsRef.current.push(audioElement);
                    console.log("[HedraCallPage] Audio track attached");
                  }
                }
              });
              
              room.on("disconnected", () => {
                console.log("[HedraCallPage] Disconnected from room");
                setConnectionStatus("Disconnected");
                setIsHedraConnected(false);
              });
              
            } catch (error) {
              console.error("[HedraCallPage] Failed to connect:", error);
              setConnectionStatus("Connection failed");
              setIsHedraConnected(false);
            }
          }
        };
        
        // Listen for LLM responses
        const handleLLMResponse = (data: { fullResponse?: string; isInterruption?: boolean }) => {
          console.log("[HedraCallPage] LLM response received");
          if (data.fullResponse && !data.isInterruption) {
            const avatarMessage: ChatMessage = {
              id: `avatar-${Date.now()}`,
              text: data.fullResponse,
              sender: "avatar",
              timestamp: Date.now(),
            };
            dispatch(addChatMessage(avatarMessage));
          }
        };
        
        // Audio streaming is now handled by AvatarChatService
        const startMicrophoneStreaming = async () => {
          console.log("[HedraCallPage] Audio streaming handled by AvatarChatService");
        };
        
        // Listen for user messages (from transcription)
        const handleTranscriptionFinal = (data: { text: string }) => {
          const userMessage: ChatMessage = {
            id: `user-${Date.now()}`,
            text: data.text,
            sender: "user",
            timestamp: Date.now(),
          };
          dispatch(addChatMessage(userMessage));
        };
        
        // Set up socket listeners
        if (avatarChatService.socket) {
          avatarChatService.socket.on("session_ready", handleSessionReady);
          avatarChatService.socket.on("llm_response_complete", handleLLMResponse);
          avatarChatService.socket.on("transcription_final", handleTranscriptionFinal);
        }
        
        // Also use avatarChatService event
        avatarChatService.on("session-ready", handleSessionReady);
        
      } catch (error) {
        console.error("[HedraCallPage] Error initializing session:", error);
        setConnectionStatus("Failed to initialize");
      }
    };
    
    initializeHedraSession();
    
    // Credit event listeners
    const handleCreditsUpdated = ({
      amount,
      newBalance,
    }: {
      amount: number;
      newBalance: number;
      totalSpent: number;
    }) => {
      console.log(`[Credits] Updated: ${amount} credits used, new balance: ${newBalance}`);
      const minutesRemaining = Math.floor(newBalance / perMinuteCost);
      setCreditBasedTimeRemaining(minutesRemaining * 60);
      
      if (newBalance >= amount && newBalance < 2 * amount) {
        dispatch(
          setBuyCreditModal([
            true,
            {
              title: "Low Credits",
              description: `Your session is ending soon due to low credits. You have ${newBalance} credits left.`,
            },
          ]),
        );
      }
    };
    
    const handleInsufficientCredits = () => {
      dispatch(
        setSessionEndModal([
          true,
          {
            title: "Session Ended",
            description: "Session ended due to insufficient credits.",
          },
        ]),
      );
      dispatch(toggleSessionEnded(true));
      cleanupCamera();
      avatarChatService.endSession();
      dispatch(toggleCameraForCall(false));
      dispatch(clearChatMessages());
    };
    
    avatarChatService.on("credits-updated", handleCreditsUpdated);
    avatarChatService.on("insufficient-credits", handleInsufficientCredits);
    
    // Handle trending tokens modal
    const handleTrendingTokens = (data: { tokens: any[]; timestamp: string }) => {
      setTrendingTokensModal({
        isOpen: true,
        tokens: data.tokens,
        timestamp: data.timestamp
      });
    };

    avatarChatService.on("trending-tokens", handleTrendingTokens);
    
    // Cleanup
    return () => {
      console.log("[HedraCallPage] Cleaning up session");
      dispatch(toggleSessionEnded(true));
      
      // Clean up audio elements
      hedraAudioElementsRef.current.forEach(audio => {
        audio.remove();
      });
      hedraAudioElementsRef.current = [];
      
      // Disconnect from LiveKit
      if (roomRef.current) {
        roomRef.current.disconnect();
        roomRef.current = null;
      }
      
      // Clean up socket listeners
      if (avatarChatService.socket) {
        avatarChatService.socket.off("session_ready");
        avatarChatService.socket.off("llm_response_complete");
        avatarChatService.socket.off("transcription_final");
      }
      
      avatarChatService.off("credits-updated", handleCreditsUpdated);
      avatarChatService.off("insufficient-credits", handleInsufficientCredits);
      avatarChatService.off("trending-tokens", handleTrendingTokens);
      
      cleanupCamera();
      avatarChatService.endSession();
      dispatch(toggleCameraForCall(false));
      dispatch(clearChatMessages());
    };
  }, [
    avatarId,
    isAuthenticated,
    user,
    isValidating,
    isValid,
    personasLoading,
    cleanupCamera,
    perMinuteCost,
  ]);
  
  // Timer with 2-minute warning for VC verdict
  useEffect(() => {
    let verdictTriggered = false;
    
    const timer = setInterval(() => {
      const elapsed = Math.floor((Date.now() - callStartTime) / 1000);
      const sessionTimeRemaining = Math.max(0, 15 * 60 - elapsed);
      
      let actualTimeRemaining = sessionTimeRemaining;
      if (creditBasedTimeRemaining !== null) {
        const creditTimeAdjusted = Math.max(0, creditBasedTimeRemaining - elapsed);
        actualTimeRemaining = Math.min(sessionTimeRemaining, creditTimeAdjusted);
      }
      
      setTimeRemaining(actualTimeRemaining);
      
      // Trigger VC verdict at 2 minutes remaining (120 seconds)
      if (!verdictTriggered && actualTimeRemaining <= 120 && actualTimeRemaining > 115 && currentPersona?.category === 'vc') {
        verdictTriggered = true;
        console.log("[HedraCallPage] Triggering VC verdict - 2 minutes remaining");
        
        // Send verdict request to backend
        if (avatarChatService.socket?.connected) {
          avatarChatService.socket.emit('request_vc_verdict', {
            avatarId,
            timeRemaining: actualTimeRemaining,
            sessionId: avatarChatService.getState().sessionId
          });
        }
      }
      
      if (actualTimeRemaining <= 0) {
        dispatch(toggleSessionEnded(true));
        cleanupCamera();
        avatarChatService.endSession();
        dispatch(toggleCameraForCall(false));
        dispatch(clearChatMessages());
        dispatch(setSessionEndModal([true]));
        clearInterval(timer);
      }
    }, 1000);
    
    return () => clearInterval(timer);
  }, [callStartTime, cleanupCamera, creditBasedTimeRemaining, currentPersona, avatarId]);
  
  // Handle flip camera
  useEffect(() => {
    const handleFlipCamera = () => {
      setFacingMode((prev) => (prev === "user" ? "environment" : "user"));
    };
    
    window.addEventListener("flip-camera", handleFlipCamera);
    return () => window.removeEventListener("flip-camera", handleFlipCamera);
  }, []);
  
  // Handle chat/music lab state changes
  useEffect(() => {
    if (isChatOpen || isMusicLabOpen) {
      setFocusedScreen(null);
    }
  }, [isChatOpen, isMusicLabOpen]);
  
  // Handle style notifications
  useEffect(() => {
    const handleStyleReady = () => {
      if (isCameraOn && !isChatOpen) {
        setShowStyleNotification(true);
        setTimeout(() => setShowStyleNotification(false), 2000);
      }
    };
    
    window.addEventListener("style-ready", handleStyleReady);
    return () => window.removeEventListener("style-ready", handleStyleReady);
  }, [isCameraOn, isChatOpen]);
  
  // Handle page unload
  useEffect(() => {
    const handleBeforeUnload = () => {
      dispatch(toggleSessionEnded(true));
      cleanupCamera();
      avatarChatService.endSession();
      dispatch(clearChatMessages());
    };
    
    window.addEventListener("beforeunload", handleBeforeUnload);
    sessionStorage.setItem("inCallPage", "true");
    
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      sessionStorage.removeItem("inCallPage");
      cleanupCamera();
    };
  }, [cleanupCamera]);
  
  // Check if avatar exists
  useEffect(() => {
    if (personas.length > 0 && !personasLoading && !currentPersona) {
      navigate("/?error=avatar-not-found");
    }
  }, [personas.length, personasLoading, currentPersona, slug, navigate]);
  
  // Loading state
  if (isLoading || !isAuthenticated || !user || isValidating || personasLoading) {
    return (
      <div className="bg-primary flex h-screen w-full items-center justify-center text-white">
        <div className="text-center">
          <div className="mb-2">
            {isValidating
              ? "Validating credits..."
              : personasLoading
                ? "Loading avatar data..."
                : "Loading..."}
          </div>
          {error && <div className="text-sm text-red-400">Credit validation error: {error}</div>}
        </div>
      </div>
    );
  }
  
  // Insufficient credits
  if (isValid === false) {
    return (
      <div className="bg-primary flex h-screen w-full items-center justify-center text-white">
        <div className="text-center">
          <div className="mb-2">Insufficient credits for this call</div>
          <div className="text-sm text-red-400">Redirecting to home...</div>
        </div>
      </div>
    );
  }
  
  return (
    <VisionCaptureProvider>
      {!isSessionEnded ? (
        <div className="bg-primary relative -mb-20 flex h-full w-full flex-col items-center justify-center">
          <div className="bg-primary relative flex h-full w-full max-w-md flex-col items-center justify-center overflow-hidden border border-white/20">
            <div className="flex h-full w-full flex-col">
              {/* Agent Screen */}
              <div
                onClick={() => handleScreenClick("agent")}
                className={cn(
                  "flex flex-1 items-center justify-center overflow-hidden object-contain transition-all duration-100 ease-in-out",
                  isChatOpen || isMusicLabOpen
                    ? "!h-[35%] flex-[unset]"
                    : "flex-1",
                  focusedScreen === "user"
                    ? "absolute right-2 bottom-25 z-20 flex aspect-[3/4] w-[40%] overflow-hidden rounded-md bg-black"
                    : "relative h-full w-full",
                )}
              >
                {/* Hedra Video Container */}
                <div className="relative h-full w-full bg-black">
                  <div
                    ref={hedraVideoContainerRef}
                    className="h-full w-full"
                  >
                    {!isHedraConnected && (
                      <div className="flex h-full items-center justify-center">
                        <div className="text-center text-white">
                          <div className="mb-4">
                            <div className="h-32 w-32 mx-auto rounded-full bg-gray-700 flex items-center justify-center">
                              <span className="text-4xl">🤖</span>
                            </div>
                          </div>
                          <div className="text-xl font-semibold mb-2">{avatarName}</div>
                          <div className="text-sm text-gray-400">{connectionStatus}</div>
                        </div>
                      </div>
                    )}
                  </div>
                  
                  {/* Timer overlay */}
                  <div className="absolute top-4 right-4 bg-black/50 rounded-lg px-3 py-1">
                    <span className="text-white text-sm">
                      {Math.floor(timeRemaining / 60)}:{(timeRemaining % 60).toString().padStart(2, '0')}
                    </span>
                  </div>
                  
                  {/* Status overlay - matches RPM implementation */}
                  {conversationState && conversationState !== "idle" && (
                    <div className="absolute bottom-8 left-1/2 -translate-x-1/2 transform rounded-full bg-black/50 px-3 py-1 text-sm text-white backdrop-blur-md select-none">
                      {conversationState}
                    </div>
                  )}
                </div>
              </div>
              
              {/* User Screen */}
              <div
                onClick={() => handleScreenClick("user")}
                className={cn(
                  "flex-1 items-center justify-center transition-all duration-100 ease-in-out",
                  focusedScreen === "agent"
                    ? "absolute right-2 bottom-25 z-20 flex aspect-[3/4] w-[40%] overflow-hidden rounded-md bg-black"
                    : "relative flex aspect-auto h-full w-full flex-1",
                )}
              >
                <UserScreen
                  ref={userVideoRef}
                  showStyleNotification={showStyleNotification}
                />
              </div>
            </div>
          </div>
          <ControlBar />
        </div>
      ) : (
        <CallEndScreen />
      )}
      <SessionEndDrawer />
      
      {/* Trending Tokens Modal */}
      <TrendingTokensModal
        isOpen={trendingTokensModal.isOpen}
        tokens={trendingTokensModal.tokens}
        timestamp={trendingTokensModal.timestamp}
        onClose={handleTrendingTokensClose}
      />
    </VisionCaptureProvider>
  );
};

export default HedraCallPage;