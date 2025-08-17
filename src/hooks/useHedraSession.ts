import { useEffect, useState } from 'react';
import { io, Socket } from 'socket.io-client';

const API_BASE_URL = import.meta.env.VITE_SERVER_URL || 'http://localhost:3005';

interface HedraSession {
  sessionId: string;
  roomName: string;
  token: string;
  avatarData: any;
}

export function useHedraSession(avatarId: string, userId: string, enabled: boolean) {
  const [session, setSession] = useState<HedraSession | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [socket, setSocket] = useState<Socket | null>(null);

  useEffect(() => {
    if (!enabled || !avatarId || !userId) return;

    setLoading(true);
    const newSocket = io(`${API_BASE_URL}/media`, {
      transports: ['websocket']
    });

    newSocket.on('connect', () => {
      console.log('[useHedraSession] Connected');
      
      // Initialize Hedra session
      newSocket.emit('init_session', {
        avatarId,
        userId,
        enableRecording: false,
        visionEnabled: false
      });
    });

    newSocket.on('session_ready', (data: any) => {
      console.log('[useHedraSession] Session ready:', data);
      // Always set the session for Hedra hooks, don't check provider again
      setSession(data);
      setLoading(false);
    });

    newSocket.on('error', (err: any) => {
      console.error('[useHedraSession] Error:', err);
      setError(new Error(err.message || 'Session creation failed'));
      setLoading(false);
    });

    setSocket(newSocket);

    return () => {
      if (newSocket) {
        newSocket.emit('end_session');
        newSocket.disconnect();
      }
    };
  }, [avatarId, userId, enabled]);

  return { session, loading, error, socket };
}