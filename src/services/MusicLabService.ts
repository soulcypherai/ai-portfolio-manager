import { Socket, io } from "socket.io-client";
import { TinyEmitter } from "tiny-emitter";
import { logError } from "../lib/errorLogger";

export interface MusicGenerationEvent {
  sessionId: string;
  requestId: string;
  status: 'generating' | 'completed' | 'failed';
  progress?: number;
  audioUrl?: string;
  title?: string;
  completionMessage?: string;
  lyrics?: string;
  genres?: string[];
  error?: string;
  generationId?: number;
}

export class MusicLabService extends TinyEmitter {
  private socket: Socket | null = null;
  private serverUrl: string;
  private isConnected = false;
  private currentSessionId: string | null = null;
  private getTokenFn: (() => string | null) | null = null;

  constructor(serverUrl?: string) {
    super();
    
    // Use provided URL, env variable, or fallback to current origin
    const envUrl = (typeof import.meta !== "undefined" &&
      import.meta.env?.VITE_SERVER_URL) as string | undefined;
    this.serverUrl =
      serverUrl ??
      envUrl ??
      (typeof window !== "undefined"
        ? window.location.origin
        : "http://localhost:3005");
  }

  /**
   * Set the token getter function
   */
  public setTokenGetter(getTokenFn: () => string | null) {
    this.getTokenFn = getTokenFn;
  }

  /**
   * Check if user is authenticated
   */
  public isAuthenticated(): boolean {
    return !!this.getTokenFn?.();
  }

  /**
   * Connect to the music lab namespace
   */
  public connect(): void {
    if (this.socket?.connected) {
      console.log('[MusicLabService] Already connected');
      return;
    }

    // Check authentication first
    if (!this.isAuthenticated()) {
      console.warn('[MusicLabService] User not authenticated, skipping connection');
      this.emit('connect_error', new Error("User not authenticated"));
      return;
    }

    // Get auth token for WebSocket authentication
    const token = this.getTokenFn?.();
    if (!token) {
      logError("[MusicLabService] No authentication token found", new Error("Missing auth token"), { section: 'music_lab' });
      this.emit('connect_error', new Error("Authentication token required"));
      return;
    }

    console.log('[MusicLabService] Connecting to music lab namespace...');

    this.socket = io(`${this.serverUrl}/media`, {
      transports: ["websocket"],
      auth: {
        token: token,
      },
    });

    this.socket.on("connect", () => {
      console.log('[MusicLabService] Connected to music lab namespace');
      this.isConnected = true;
      this.emit('connected');
    });

    this.socket.on("connect_error", (err) => {
      logError("[MusicLabService] Connection error", err, { section: 'music_lab' });
      this.isConnected = false;
      
      // Check if it's an authentication error
      if (err.message?.includes('Authentication') || err.message?.includes('token')) {
        console.warn('[MusicLabService] Authentication failed - user may need to log in again');
      }
      
      this.emit('connect_error', err);
    });

    this.socket.on("disconnect", (reason) => {
      console.log('[MusicLabService] Disconnected:', reason);
      this.isConnected = false;
      this.emit('disconnected', reason);
    });

    // Music generation event handlers
    this.socket.on("music_generation_progress", (data: MusicGenerationEvent) => {
      console.log('[MusicLabService] Generation progress:', data);
      this.emit('music_generation_progress', data);
    });

    this.socket.on("music_generation_completed", (data: MusicGenerationEvent) => {
      console.log('[MusicLabService] Generation completed:', data);
      this.emit('music_generation_completed', data);
    });

    this.socket.on("music_generation_failed", (data: MusicGenerationEvent) => {
      console.log('[MusicLabService] Generation failed:', data);
      this.emit('music_generation_failed', data);
    });
  }

  /**
   * Disconnect from the music lab namespace
   */
  public disconnect(): void {
    if (this.socket) {
      this.socket.disconnect();
      this.socket = null;
    }
    this.isConnected = false;
    this.currentSessionId = null;
  }

  /**
   * Join a session room to receive session-specific events
   */
  public joinSession(sessionId: string): void {
    if (!this.socket?.connected) {
      console.warn('[MusicLabService] Cannot join session - not connected');
      return;
    }

    if (this.currentSessionId === sessionId) {
      console.log('[MusicLabService] Already in session:', sessionId);
      return;
    }

    // Store session ID locally. No server-side join needed with /media namespace targeting socket IDs.
    this.currentSessionId = sessionId;
    console.log('[MusicLabService] Stored session ID for music lab:', sessionId);
  }

  /**
   * Leave the current session room
   */
  public leaveSession(): void {
    if (!this.socket?.connected || !this.currentSessionId) {
      return;
    }

    // No-op: session rooms are not used on /media
    this.currentSessionId = null;
  }

  /**
   * Get connection status
   */
  public get connected(): boolean {
    return this.isConnected && this.socket?.connected === true;
  }

  /**
   * Get current session ID
   */
  public get sessionId(): string | null {
    return this.currentSessionId;
  }
}

// Create singleton instance
export const musicLabService = new MusicLabService(); 