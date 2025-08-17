import { TinyEmitter } from "tiny-emitter";
import { logError } from "../lib/errorLogger";

export interface RemixResult {
  audioUrl: string;
  visemes: any;
}

export interface LyricsGenerationResult {
  lyrics: string;
  status: 'success' | 'error';
  error?: string;
}

export class GestureMusicService extends TinyEmitter {
  private serverUrl: string;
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
   * Generate lyrics for a given persona using LLM
   */
  public async generateLyrics(personaId: string): Promise<LyricsGenerationResult> {
    try {
      const lyrics = await this.callGestureLyricsLLM(personaId);
      return {
        lyrics,
        status: 'success'
      };
    } catch (error) {
      logError("[GestureMusicService] Error generating lyrics", error, { 
        section: 'gesture_music',
        personaId 
      });
      
      return {
        lyrics: "",
        status: 'error',
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  }

  /**
   * Call backend LLM for gesture lyrics generation
   */
  private async callGestureLyricsLLM(personaId: string): Promise<string> {
    const token = this.getTokenFn?.();
    if (!token) {
      throw new Error("Authentication token required for LLM lyrics");
    }

    const response = await fetch(`${this.serverUrl}/api/music-lab/generate-gesture-lyrics`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      credentials: "include",
      body: JSON.stringify({
        avatarId: personaId,
        musicContext: {
          mood: 'energetic',
          duration: 'short'
        }
      })
    });

    if (!response.ok) {
      throw new Error(`LLM API error: ${response.status}`);
    }

    const data = await response.json();
    return data.lyrics;
  }

  /**
   * Upload audio blob and get URL for further processing
   */
  public async uploadAudioBlob(audioBlob: Blob): Promise<string> {
    try {
      const token = this.getTokenFn?.();
      if (!token) {
        throw new Error("Authentication token required");
      }

      // Create FormData for file upload
      const formData = new FormData();
      formData.append('audio', audioBlob, 'gesture-recording.webm');

      const response = await fetch(`${this.serverUrl}/api/music-lab/upload`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`
        },
        credentials: "include",
        body: formData
      });

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const data = await response.json();
      return data.publicUrl;
    } catch (error) {
      logError("[GestureMusicService] Error uploading audio", error, { 
        section: 'gesture_music'
      });
      
      throw error;
    }
  }

  /**
   * Generate music from lyrics using existing music lab endpoint
   */
  public async generateMusicFromLyrics(
    lyrics: string,
    personaId: string,
    sessionId: string
  ): Promise<{ requestId: string; generationId: number }> {
    try {
      const token = this.getTokenFn?.();
      if (!token) {
        throw new Error("Authentication token required");
      }

      const response = await fetch(`${this.serverUrl}/api/music-lab/generate-from-lyrics`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        credentials: "include",
        body: JSON.stringify({
          lyrics,
          avatarId: personaId,
          sessionId,
          genres: ['electronic', 'experimental'] // Default genres for gesture music
        })
      });

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const data = await response.json();
      return {
        requestId: data.requestId,
        generationId: data.generationId
      };
    } catch (error) {
      logError("[GestureMusicService] Error generating music from lyrics", error, { 
        section: 'gesture_music',
        personaId 
      });
      
      throw error;
    }
  }

  /**
   * Complete remix workflow: generate lyrics + create music from gesture recording
   */
  public async completeRemix(
    _audioBlob: Blob,
    personaId: string,
    sessionId: string
  ): Promise<RemixResult> {
    try {
      console.log('[GestureMusicService] Starting gesture music workflow...');
      
      // Step 1: Generate lyrics
      const lyricsResult = await this.generateLyrics(personaId);
      if (lyricsResult.status === 'error') {
        throw new Error(`Failed to generate lyrics: ${lyricsResult.error}`);
      }

      console.log('[GestureMusicService] Lyrics generated:', lyricsResult.lyrics);

      // Step 2: Generate music from lyrics using existing music lab
      const musicGeneration = await this.generateMusicFromLyrics(
        lyricsResult.lyrics, 
        personaId, 
        sessionId
      );
      
      console.log('[GestureMusicService] Music generation started:', musicGeneration);
      
      // For now, return a mock result since the actual music generation is async
      // The real audio will be delivered via WebSocket events
      const mockResult = {
        audioUrl: '', // Will be provided via WebSocket when ready
        visemes: [], // Will be generated when audio is ready
        requestId: musicGeneration.requestId,
        generationId: musicGeneration.generationId
      };
      
      this.emit('remix_completed', mockResult);
      
      return mockResult;
    } catch (error) {
      logError("[GestureMusicService] Error in complete gesture music workflow", error, { 
        section: 'gesture_music',
        personaId 
      });
      
      this.emit('remix_failed', error);
      throw error;
    }
  }
}

// Create singleton instance
export const gestureMusicService = new GestureMusicService();