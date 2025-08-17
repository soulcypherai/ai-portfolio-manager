import { useRef, useState } from "react";

import { useAuth } from "@/contexts/AuthContext";
import { logError } from "@/lib/errorLogger";
import { RootState, dispatch, useSelector } from "@/store";
import {
  addChatMessage,
  toggleChatOpen,
  toggleMusicLabOpen,
} from "@/store/slices/session";
import { useParams } from "react-router-dom";

import type { ChatMessage, Persona } from "@/types/slices";

const API_URL = import.meta.env.VITE_SERVER_URL || "http://localhost:3005";

// Comprehensive genre list for music generation
const ALL_GENRES = [
  "pop",
  "rock",
  "electronic",
  "hip-hop",
  "r&b",
  "jazz",
  "classical",
  "country",
  "folk",
  "blues",
  "reggae",
  "punk",
  "metal",
  "indie",
  "dance",
  "house",
  "techno",
  "trance",
  "dubstep",
  "ambient",
  "lofi",
  "chill",
  "soul",
  "funk",
  "disco",
  "reggaeton",
  "latin",
  "trap",
  "drill",
  "garage",
  "drum & bass",
];

type MusicMode = "lyrics" | "remix";
type MusicLabStatus =
  | "idle"
  | "validating"
  | "generating"
  | "completed"
  | "error";

interface GeneratedTrack {
  id: string;
  url: string;
  title: string;
  timestamp: number;
}

const MusicLab = () => {
  const [mode, setMode] = useState<MusicMode>("lyrics");
  const [status, setStatus] = useState<MusicLabStatus>("idle");
  const [lyricsInput, setLyricsInput] = useState("");
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [generatedTrack, setGeneratedTrack] = useState<GeneratedTrack | null>(
    null,
  );
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [showAllGenres, setShowAllGenres] = useState(false);
  const [referenceAudioFile, setReferenceAudioFile] = useState<File | null>(
    null,
  );
  const [referenceAudioUrl, setReferenceAudioUrl] = useState<string | null>(
    null,
  );
  const [isUploadingReference, setIsUploadingReference] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const referenceAudioInputRef = useRef<HTMLInputElement>(null);
  const { slug } = useParams();
  const personas = useSelector((state: RootState) => state.app.personas);
  const currentPersona = personas.find((p: Persona) => p.slug === slug);
  const avatarId = currentPersona?.id;
  const { getToken, isMiniApp } = useAuth();

  if (!currentPersona || currentPersona.category !== "producer") {
    return null;
  }

  // Get avatar's preferred genres
  const avatarPreferredGenres = currentPersona?.preferredGenres || [];

  // Initialize selected genres with avatar's preferred genres
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const [selectedGenres, setSelectedGenres] = useState<string[]>(
    avatarPreferredGenres,
  );

  const handleGenreToggle = (genre: string) => {
    setSelectedGenres((prev) =>
      prev.includes(genre) ? prev.filter((g) => g !== genre) : [...prev, genre],
    );
  };

  const handleReferenceAudioUpload = async (file: File) => {
    setIsUploadingReference(true);
    setError(null);

    try {
      const token = getToken();
      if (!token && !isMiniApp) {
        throw new Error("Authentication required");
      }

      const formData = new FormData();
      formData.append("audio", file);

      // Prepare headers based on platform
      const headers: Record<string, string> = {};

      // Only add Authorization header for web platform
      if (!isMiniApp && token) {
        headers.Authorization = `Bearer ${token}`;
      }

      const fetchOptions: RequestInit = {
        method: "POST",
        headers,
        body: formData,
      };

      // Add credentials for Mini App
      if (isMiniApp) {
        fetchOptions.credentials = "include";
      }

      const response = await fetch(
        `${API_URL}/api/music-lab/upload-reference-audio`,
        fetchOptions,
      );

      if (!response.ok) {
        throw new Error(`Upload failed: ${response.statusText}`);
      }

      const result = await response.json();
      setReferenceAudioUrl(result.url);
      setReferenceAudioFile(file);
    } catch (err) {
      logError("Reference audio upload failed", err, { section: "music_lab" });
      setError("Failed to upload reference audio. Please try again.");
      setReferenceAudioFile(null);
    } finally {
      setIsUploadingReference(false);
    }
  };

  const handleGenerate = async () => {
    if (mode === "lyrics" && lyricsInput.trim().length < 5) {
      setError("Please enter at least 5 characters for lyrics");
      return;
    }

    if (mode === "remix" && !uploadedFile) {
      setError("Please upload an audio file to remix");
      return;
    }

    setStatus("generating");
    setProgress(0);
    setError(null);

    // Simulate progress
    const progressInterval = setInterval(() => {
      setProgress((prev) => {
        if (prev >= 80) return prev;
        return prev + Math.random() * 10;
      });
    }, 1000);

    try {
      const endpoint =
        mode === "lyrics"
          ? `${API_URL}/api/music-lab/generate-from-lyrics`
          : `${API_URL}/api/music-lab/remix-audio`;

      // Get auth token
      const token = getToken();
      if (!token && !isMiniApp) {
        throw new Error("Authentication required");
      }

      // Use consistent session ID format
      const sessionId = `${Date.now()}-${avatarId}`;

      // Create generating message ID for lyrics mode
      const feedbackMessageId =
        mode === "lyrics" ? `music-feedback-${Date.now()}` : undefined;

      const requestBody = {
        sessionId,
        avatarId,
        genres: selectedGenres,
        generatingMessageId: feedbackMessageId,
        ...(referenceAudioUrl && { referenceAudioUrl }),
        ...(mode === "lyrics"
          ? { lyrics: lyricsInput.trim() }
          : { audioFileUrl: (uploadedFile as any)?.uploadUrl }),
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
        method: "POST",
        headers,
        body: JSON.stringify(requestBody),
      };

      // Add credentials for Mini App
      if (isMiniApp) {
        fetchOptions.credentials = "include";
      }

      const response = await fetch(endpoint, fetchOptions);

      if (!response.ok) {
        throw new Error(`Generation failed: ${response.statusText}`);
      }

      const result = await response.json();

      if (mode === "lyrics") {
        // Add user lyrics message to chat immediately
        const userMessage: ChatMessage = {
          id: `user-${Date.now()}`,
          text: lyricsInput.trim(),
          sender: "user",
          timestamp: Date.now(),
        };
        dispatch(addChatMessage(userMessage));

        // Show avatar feedback with generating loader immediately
        const feedbackMsgId =
          result.generatingMessageId || `music-feedback-${Date.now()}`;
        const feedbackMessage: ChatMessage = {
          id: feedbackMsgId,
          text: result.feedback || "Great! Working on your track...",
          sender: "avatar",
          timestamp: Date.now(),
          type: "music_generation",
          musicData: {
            generationType: "lyrics",
            status: "generating",
            requestId: result.requestId,
            lyrics: lyricsInput.trim(),
            genres: selectedGenres,
            generatingMessageId: feedbackMsgId,
          },
        };
        dispatch(addChatMessage(feedbackMessage));

        // Switch back to chat immediately to see the conversation
        dispatch(toggleMusicLabOpen(false));
        dispatch(toggleChatOpen(true));

        // Reset form
        setLyricsInput("");
        setSelectedGenres([]);
        setReferenceAudioFile(null);
        setReferenceAudioUrl(null);
        setStatus("idle");
        setProgress(0);
      } else {
        // For remix, keep the existing behavior since it might complete faster
        const generatedTrack: GeneratedTrack = {
          id: result.requestId || `track-${Date.now()}`,
          url: result.audio?.url || "",
          title: "Remixed Track",
          timestamp: Date.now(),
        };

        setGeneratedTrack(generatedTrack);
        setStatus("completed");
        setProgress(100);
      }
    } catch (err) {
      logError("Music generation failed", err, { section: "music_lab" });
      setError("Failed to generate music. Please try again.");
      setStatus("error");
    } finally {
      clearInterval(progressInterval);
    }
  };

  const handleCancel = () => {
    setStatus("idle");
    setProgress(0);
    setError(null);
  };

  const handleStartAnother = () => {
    setStatus("idle");
    setProgress(0);
    setGeneratedTrack(null);
    setLyricsInput("");
    setUploadedFile(null);
    setSelectedGenres([]);
    setReferenceAudioFile(null);
    setReferenceAudioUrl(null);
    setError(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
    if (referenceAudioInputRef.current) {
      referenceAudioInputRef.current.value = "";
    }
  };

  const handleDownload = () => {
    if (generatedTrack) {
      const link = document.createElement("a");
      link.href = generatedTrack.url;
      link.download = `${generatedTrack.title}.mp3`;
      link.click();
    }
  };

  const handleBackToChat = () => {
    dispatch(toggleMusicLabOpen(false));
    dispatch(toggleChatOpen(true));
  };

  const canGenerate =
    mode === "lyrics"
      ? lyricsInput.trim().length >= 5
      : uploadedFile !== null && (uploadedFile as any)?.uploadUrl;

  return (
    <div className="absolute right-0 left-0 flex h-full w-full flex-col bg-black/90 pb-21 backdrop-blur-sm">
      {/* Header */}
      <div className="border-b border-white/20 p-4">
        <h3 className="text-lg font-semibold text-white">Music Lab</h3>
        <p className="text-sm text-gray-400">
          {currentPersona?.name
            ? `Collaborate with ${currentPersona.name}`
            : "Create music together"}
        </p>
      </div>

      {/* Music Lab Content Area */}
      <div className="flex flex-1 flex-col space-y-3 overflow-y-auto p-4">
        {status === "idle" && (
          <>
            {/* Mode Selector */}
            <div className="mb-4 flex gap-2">
              {/*
              <button
                onClick={() => setMode("remix")}
                className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${mode === "remix"
                  ? "bg-accent text-black"
                  : "bg-white/10 text-white hover:bg-white/20"
                  }`}
              >
                🎵 Remix Audio
              </button>
              */}
              <button
                onClick={() => setMode("lyrics")}
                className={`rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
                  mode === "lyrics"
                    ? "bg-accent text-black"
                    : "bg-white/10 text-white hover:bg-white/20"
                }`}
              >
                📝 Lyrics → Music
              </button>
            </div>

            {/* Input Area */}
            {mode === "lyrics" && (
              <div>
                <label className="mb-2 block text-sm font-medium text-gray-300">
                  Your Lyrics
                </label>
                <textarea
                  value={lyricsInput}
                  onChange={(e) => setLyricsInput(e.target.value)}
                  placeholder="Write your lyrics here... (at least 5 characters)"
                  className="focus:border-accent h-16 w-full resize-none rounded-lg border border-white/20 bg-white/10 p-3 text-white placeholder-gray-400 focus:outline-none"
                  maxLength={1000}
                />
                <div className="mt-1 text-right text-xs text-gray-400">
                  {lyricsInput.length}/1000
                </div>
              </div>
            )}
            {/* (remix UI hidden for now) */}
            {/*
            {mode === "remix" && (
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  Upload Audio File
                </label>
                <div
                  className="border-2 border-dashed border-white/20 rounded-lg p-6 text-center cursor-pointer hover:border-accent transition-colors"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="audio/*"
                    onChange={handleFileUpload}
                    className="hidden"
                  />
                  {uploadedFile ? (
                    <div>
                      <div className="text-accent mb-2">✓ File uploaded</div>
                      <div className="text-white text-sm">{uploadedFile.name}</div>
                      <div className="text-gray-400 text-xs">
                        {(uploadedFile.size / (1024 * 1024)).toFixed(1)} MB
                      </div>
                    </div>
                  ) : (
                    <div>
                      <div className="text-gray-400 mb-2">🎵</div>
                      <div className="text-white">Drop audio file or click to browse</div>
                      <div className="text-gray-400 text-xs mt-1">
                        MP3, WAV, OGG, M4A (max 10MB)
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
            */}

            {/* Genre & Reference Audio */}
            <div className="space-y-3">
              <div>
                <label className="mb-2 block text-sm font-medium text-gray-300">
                  Genre/Mood
                </label>
                <div className="flex max-h-32 flex-wrap gap-1 overflow-y-auto">
                  {(!showAllGenres
                    ? avatarPreferredGenres
                    : [
                        ...avatarPreferredGenres,
                        ...ALL_GENRES.filter(
                          (g) => !avatarPreferredGenres.includes(g),
                        ),
                      ]
                  ).map((genre) => (
                    <button
                      key={genre}
                      onClick={() => handleGenreToggle(genre)}
                      className={`rounded px-2 py-1 text-xs transition-colors ${
                        selectedGenres.includes(genre)
                          ? "bg-accent text-black"
                          : avatarPreferredGenres.includes(genre)
                            ? "bg-blue-600/50 text-white hover:bg-blue-600"
                            : "bg-white/10 text-white hover:bg-white/20"
                      }`}
                    >
                      {genre}
                      {avatarPreferredGenres.includes(genre) && (
                        <span className="ml-1">⭐</span>
                      )}
                    </button>
                  ))}
                </div>
                {ALL_GENRES.length > avatarPreferredGenres.length && (
                  <button
                    className="text-accent mt-2 text-xs underline"
                    onClick={() => setShowAllGenres((v) => !v)}
                  >
                    {showAllGenres ? "Show less" : "Show all genres"}
                  </button>
                )}
                {avatarPreferredGenres.length > 0 && (
                  <p className="mt-1 text-xs text-gray-400">
                    ⭐ = {currentPersona?.name}'s preferred genres. You can
                    select any combination.
                  </p>
                )}
              </div>

              <div>
                <label className="mb-2 block text-sm font-medium text-gray-300">
                  Reference Audio (optional)
                </label>
                {referenceAudioFile ? (
                  <div className="rounded-lg border border-white/20 bg-white/10 p-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="text-accent text-sm">
                          ✓ Reference audio uploaded
                        </div>
                        <div className="text-xs text-white">
                          {referenceAudioFile.name}
                        </div>
                        <div className="text-xs text-gray-400">
                          {(referenceAudioFile.size / (1024 * 1024)).toFixed(1)}{" "}
                          MB
                        </div>
                      </div>
                      <button
                        onClick={() => {
                          setReferenceAudioFile(null);
                          setReferenceAudioUrl(null);
                          if (referenceAudioInputRef.current) {
                            referenceAudioInputRef.current.value = "";
                          }
                        }}
                        className="text-xs text-red-400 hover:text-red-300"
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                ) : (
                  <input
                    ref={referenceAudioInputRef}
                    type="file"
                    accept="audio/*"
                    disabled={isUploadingReference}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) {
                        handleReferenceAudioUpload(file);
                      }
                    }}
                    className="w-full text-xs text-gray-400 file:mr-2 file:rounded file:border-0 file:bg-white/10 file:px-2 file:py-1 file:text-xs file:text-white hover:file:bg-white/20 disabled:opacity-50"
                  />
                )}
                {isUploadingReference && (
                  <div className="mt-1 flex items-center gap-2 text-xs text-gray-400">
                    <div className="h-3 w-3 animate-spin rounded-full border border-white/30 border-t-white"></div>
                    Uploading reference audio...
                  </div>
                )}
              </div>
            </div>

            {/* Error Display */}
            {error && (
              <div className="rounded-lg border border-red-500/50 bg-red-900/50 p-3 text-sm text-red-200">
                {error}
              </div>
            )}
          </>
        )}

        {status === "generating" && (
          <div className="text-center">
            <div className="mb-4">
              <div className="relative mx-auto mb-4 h-16 w-16">
                <div className="border-t-accent h-16 w-16 animate-spin rounded-full border-4 border-white/20"></div>
              </div>
              <h4 className="mb-2 text-lg font-medium text-white">
                Creating your track...
              </h4>
              <p className="text-sm text-gray-400">
                This usually takes 30-60 seconds
              </p>
            </div>

            <div className="mb-4">
              <div className="h-2 w-full rounded-full bg-white/20">
                <div
                  className="bg-accent h-2 rounded-full transition-all duration-300"
                  style={{ width: `${progress}%` }}
                ></div>
              </div>
              <div className="mt-1 text-right text-xs text-gray-400">
                {Math.round(progress)}%
              </div>
            </div>

            <button
              onClick={handleCancel}
              className="rounded-lg bg-white/10 px-4 py-2 text-white transition-colors hover:bg-white/20"
            >
              Cancel
            </button>
          </div>
        )}

        {status === "completed" && generatedTrack && (
          <div className="text-center">
            <div className="mb-4">
              <div className="text-accent mb-2 text-4xl">🎵</div>
              <h4 className="mb-2 text-lg font-medium text-white">
                {generatedTrack.title}
              </h4>
              <p className="text-sm text-gray-400">
                Track generated successfully!
              </p>
            </div>

            <div className="mb-6">
              <audio
                ref={audioRef}
                controls
                className="w-full"
                src={generatedTrack.url}
              />
            </div>

            <div className="flex gap-2">
              <button
                onClick={handleDownload}
                className="flex-1 rounded-lg bg-white/10 py-2 text-white transition-colors hover:bg-white/20"
              >
                Download
              </button>
              <button
                onClick={() =>
                  navigator.share?.({
                    url: generatedTrack.url,
                    title: generatedTrack.title,
                  })
                }
                className="flex-1 rounded-lg bg-white/10 py-2 text-white transition-colors hover:bg-white/20"
              >
                Share
              </button>
              <button
                onClick={handleStartAnother}
                className="bg-accent hover:bg-accent/90 flex-1 rounded-lg py-2 text-black transition-colors"
              >
                Create Another
              </button>
            </div>
          </div>
        )}

        {status === "error" && (
          <div className="text-center">
            <div className="mb-4 text-4xl text-red-400">⚠️</div>
            <h4 className="mb-2 text-lg font-medium text-white">
              Generation Failed
            </h4>
            <p className="mb-4 text-sm text-gray-400">{error}</p>
            <button
              onClick={handleStartAnother}
              className="bg-accent hover:bg-accent/90 rounded-lg px-6 py-2 text-black transition-colors"
            >
              Try Again
            </button>
          </div>
        )}
      </div>

      {/* Action Buttons - Fixed at bottom */}
      {status === "idle" && (
        <div className="border-t border-white/20 bg-black/90 p-4 backdrop-blur-sm">
          <div className="flex gap-2">
            <button
              onClick={handleBackToChat}
              className="rounded-lg bg-white/10 px-4 py-3 text-white transition-colors hover:bg-white/20"
            >
              ←
            </button>
            <button
              onClick={handleGenerate}
              disabled={!canGenerate}
              className={`flex-1 rounded-lg py-3 font-medium transition-colors ${
                canGenerate
                  ? "bg-accent hover:bg-accent/90 text-black"
                  : "cursor-not-allowed bg-gray-600 text-gray-400"
              }`}
            >
              {mode === "lyrics" ? "Generate Track" : "Remix It"}
              {selectedGenres.length > 0 && ` (${selectedGenres.join(", ")})`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default MusicLab;
