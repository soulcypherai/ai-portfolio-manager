import { useEffect, useState, useRef, useCallback } from 'react';
import {
  RoomContext,
  VideoTrack,
  RoomAudioRenderer,
  useVoiceAssistant,
} from '@livekit/components-react';
import { Room, RoomEvent } from 'livekit-client';

interface HedraStreamViewProps {
  sessionId: string;
  roomName: string;
  token: string;
  wsUrl?: string;
  avatarData: {
    id: string;
    name: string;
    hedraAvatarId?: string;
    voiceId?: string;
  };
  onSessionEnd?: () => void;
  onAvatarLoaded?: () => void;
}

/**
 * Hedra Stream View Component
 * Displays Hedra avatar video stream from LiveKit using Voice Assistant pattern
 */
export function HedraStreamView({
  roomName,
  token,
  wsUrl,
  avatarData,
  onSessionEnd,
  onAvatarLoaded
}: HedraStreamViewProps) {
  const [error, setError] = useState<string | null>(null);
  const [room] = useState(new Room());
  const [isConnected, setIsConnected] = useState(false);
  const mountedRef = useRef(true);
  const [hasAttemptedConnection, setHasAttemptedConnection] = useState(false);
  const pcIntervalIdsRef = useRef<number[]>([]);
  
  // Add media device error handler
  const onDeviceFailure = useCallback((error: Error) => {
    console.error('[HedraStreamView] Device failure:', error);
    setError('Error with media devices. Please refresh and try again.');
  }, []);

  useEffect(() => {
    room.on(RoomEvent.MediaDevicesError, onDeviceFailure);
    return () => {
      room.off(RoomEvent.MediaDevicesError, onDeviceFailure);
    };
  }, [room, onDeviceFailure]);

  // Define connectToRoom with useCallback to prevent recreation and race conditions
  const connectToRoom = useCallback(async () => {
    // Prevent multiple connection attempts
    if (room.state === 'connected' || room.state === 'connecting') {
      console.log('[HedraStreamView] Already connected or connecting:', room.state);
      return;
    }

    try {
        
        const serverUrl = wsUrl || import.meta.env.VITE_LIVEKIT_URL || 'wss://aishark-fnmrjz5d.livekit.cloud';
        console.log('[HedraStreamView] Connecting to LiveKit room:', roomName);
        console.log('[HedraStreamView] Server URL:', serverUrl);
        console.log('[HedraStreamView] Token (first 20 chars):', token.substring(0, 20));
        
        await room.connect(serverUrl, token);
        
        if (!mountedRef.current) {
          console.log('[HedraStreamView] Component unmounted during connection');
          return;
        }
        
        console.log('[HedraStreamView] Connected to LiveKit room');
        console.log('[HedraStreamView] Room state:', room.state);
        console.log('[HedraStreamView] Participants:', room.remoteParticipants?.size || 0);
        
        setIsConnected(true);
        
        // Log when we receive tracks
        room.on('trackSubscribed', (track, _publication, participant) => {
          console.log('[HedraStreamView] Track subscribed:', track.kind, 'from', participant.identity);
        });

        // Room connection state changes (LiveKit event)
        try {
          room.on(RoomEvent.ConnectionStateChanged, (state) => {
            console.log('[HedraStreamView] LK connection state:', state);
          });
        } catch {}

        // Attach RTCPeerConnection diagnostics (subscriber and publisher if available)
        const engine: any = (room as any)?.engine;
        const pcManager: any = engine?.pcManager;
        const subscriberPc: RTCPeerConnection | undefined = pcManager?.subscriber?.pc;
        const publisherPc: RTCPeerConnection | undefined = pcManager?.publisher?.pc;

        const attachPcLogs = (pc: RTCPeerConnection | undefined, label: string) => {
          if (!pc) return;
          try {
            pc.oniceconnectionstatechange = () => {
              console.warn('[HedraStreamView] ICE state (' + label + '):', pc.iceConnectionState);
            };
            (pc as any).onconnectionstatechange = () => {
              console.warn('[HedraStreamView] PC state (' + label + '):', (pc as any).connectionState);
            };
          } catch {}
          const id = window.setInterval(async () => {
            try {
              const stats = await pc.getStats();
              let selectedPair: any = null;
              stats.forEach((s: any) => {
                if (s.type === 'transport' && s.selectedCandidatePairId) {
                  selectedPair = stats.get(s.selectedCandidatePairId);
                }
              });
              if (selectedPair) {
              }
            } catch {}
          }, 3000);
          pcIntervalIdsRef.current.push(id);
        };

        attachPcLogs(subscriberPc, 'subscriber');
        attachPcLogs(publisherPc, 'publisher');
        
      } catch (err: unknown) {
        if (!mountedRef.current) return;
        console.error('[HedraStreamView] Failed to connect:', err);
        if (err && typeof err === 'object') {
          const anyErr = err as { message?: string; code?: string | number; name?: string };
          console.error('[HedraStreamView] Error details:', {
            message: anyErr.message,
            code: anyErr.code,
            name: anyErr.name,
          });
          setError(anyErr.message || 'Connection error');
        } else {
          setError('Connection error');
        }
      }
  }, [roomName, token, wsUrl, room]);

  useEffect(() => {
    if (!token || !roomName) {
      console.log('[HedraStreamView] No token or roomName:', { token: !!token, roomName });
      return;
    }

    if (!hasAttemptedConnection && room.state === 'disconnected') {
      setHasAttemptedConnection(true);
      connectToRoom();
    }

    return () => {
      // Clear diagnostic intervals
      if (pcIntervalIdsRef.current.length) {
        pcIntervalIdsRef.current.forEach((id) => clearInterval(id));
        pcIntervalIdsRef.current = [];
      }
      // Don't disconnect if we're still mounted and connected
    };
  }, [token, roomName, hasAttemptedConnection, connectToRoom]);
  
  // Track component mount state
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  
  // Cleanup on unmount - minimal dependencies like the working implementation
  useEffect(() => {
    return () => {
      if (room.state === 'connected') {
        room.disconnect();
      }
      // Clear diagnostic intervals
      if (pcIntervalIdsRef.current.length) {
        pcIntervalIdsRef.current.forEach((id) => clearInterval(id));
        pcIntervalIdsRef.current = [];
      }
      onSessionEnd?.();
    };
  }, []);

  if (!token || !roomName) {
    return (
      <div className="relative w-full h-full bg-gradient-to-b from-gray-900 to-black flex items-center justify-center">
        <div className="text-white text-lg animate-pulse">
          Waiting for session...
        </div>
      </div>
    );
  }

  return (
    <RoomContext.Provider value={room}>
      <HedraVideoContent 
        avatarData={avatarData} 
        onAvatarLoaded={onAvatarLoaded}
        error={error}
        isConnected={isConnected}
      />
      <RoomAudioRenderer />
    </RoomContext.Provider>
  );
}

function HedraVideoContent({ 
  avatarData, 
  onAvatarLoaded,
  error,
  isConnected
}: { 
  avatarData: HedraStreamViewProps['avatarData'];
  onAvatarLoaded?: () => void;
  error: string | null;
  isConnected: boolean;
}) {
  const { state: agentState, videoTrack } = useVoiceAssistant();

  useEffect(() => {
    if (videoTrack && onAvatarLoaded) {
      onAvatarLoaded();
    }
  }, [videoTrack, onAvatarLoaded]);

  return (
    <div className="relative w-full h-full bg-gradient-to-b from-gray-900 to-black">
      {/* Loading state */}
      {!isConnected && !error && (
        <div className="absolute inset-0 flex items-center justify-center z-10">
          <div className="text-white text-lg animate-pulse">
            Connecting to Hedra avatar...
          </div>
        </div>
      )}

      {/* Error state */}
      {error && (
        <div className="absolute inset-0 flex items-center justify-center z-10">
          <div className="text-red-400 text-center">
            <p className="text-lg font-medium mb-2">Connection Error</p>
            <p className="text-sm">{error}</p>
          </div>
        </div>
      )}

      {/* Video container - exactly like reference implementation */}
      <div className="relative w-full h-full flex items-center justify-center">
        {videoTrack ? (
          <VideoTrack
            trackRef={videoTrack}
            className="w-full h-full object-contain"
          />
        ) : isConnected ? (
          <div className="text-white text-center space-y-4 p-4">
            <div className="h-8 w-8 animate-spin rounded-full border-2 border-white/30 border-t-white mx-auto"></div>
            <div className="text-sm font-medium">
              {agentState === 'disconnected' ? 'Disconnected' :
               agentState === 'connecting' ? 'Connecting to Hedra...' :
               agentState === 'initializing' ? 'Initializing avatar...' :
               'Waiting for video...'}
            </div>
          </div>
        ) : null}
      </div>

      {/* Avatar info overlay */}
      {isConnected && (
        <div className="absolute bottom-4 left-4 bg-black/50 backdrop-blur-sm rounded-lg p-3">
          {avatarData.hedraAvatarId && (
            <p className="text-gray-400 text-xs mt-1">ID: {avatarData.hedraAvatarId.slice(0, 8)}...</p>
          )}
        </div>
      )}
    </div>
  );
}