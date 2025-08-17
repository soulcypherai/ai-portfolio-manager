import { ElevenLabsClient } from "@elevenlabs/elevenlabs-js";
import { captureError, trackSpan } from "../lib/monitoring.js";
import { getPersonaVoiceId } from "../personas/config.js";
import { logger } from "../lib/cloudwatch-logger.js";
import { sendDataToRoom } from "../livekit/client.js";

const MODEL_ID = "eleven_flash_v2_5";
const DEFAULT_VOICE_ID = "pNInz6obpgDQGcFmaJgB"; // Adam - a standard, professional voice

/* ---------- shared helpers ---------- */
const ensureApiKey = () => {
  if (!process.env.ELEVENLABS_API_KEY)
    throw new Error("ElevenLabs API key not configured");
};

const preprocessTextForTTS = (txt) =>
  txt
    .replace(/\bUI\b/g, "user interface")
    .replace(/\bAPI\b/g, "A P I")
    .replace(/\bCEO\b/g, "C E O")
    .replace(/\bCTO\b/g, "C T O")
    .replace(/\bVC\b/g, "venture capital")
    .replace(/\bSaaS\b/g, "Software as a Service")
    .replace(/\bAI\b/g, "artificial intelligence")
    .replace(/\bML\b/g, "machine learning")
    .replace(/\.{3,}/g, "...")
    .replace(/!{2,}/g, "!")
    .replace(/\?{2,}/g, "?")
    .trim()
    .replace(/[^.!?]$/, (m) => m + ".");

/* ---------- streaming (NDJSON) ---------- */
export async function synthesizeTTSStreaming(text, avatarId, socket) {
  const processed = preprocessTextForTTS(text);
  
  // Check if this is a Hedra session - if so, send text to LiveKit room instead of TTS
  if (socket.avatarSession && socket.avatarSession.provider === 'hedra') {
    try {
      logger.info('Sending text to Hedra agent via LiveKit', {
        sessionId: socket.avatarSession.sessionId,
        roomName: socket.avatarSession.roomName,
        textLength: processed.length,
        component: 'ttsSynth'
      });
      
      await sendDataToRoom(socket.avatarSession.roomName, processed);
      
      // Emit event to let client know the message was sent
      socket.emit('hedra_text_sent', { text: processed });
      
      return true;
    } catch (error) {
      logger.error('Failed to send text to Hedra agent', {
        error: error.message,
        roomName: socket.avatarSession.roomName,
        component: 'ttsSynth'
      });
      return false;
    }
  }
  
  // For non-Hedra sessions, continue with normal TTS
  let voiceId = await getPersonaVoiceId(avatarId);
  if (!voiceId) {
    logger.warn('Voice ID for avatar not found, using default', { avatarId, defaultVoiceId: DEFAULT_VOICE_ID, component: 'ttsSynth' });
    voiceId = DEFAULT_VOICE_ID;
  }
  
  return trackSpan("tts.synthesize_streaming", "tts", {
    "tts.model_id": MODEL_ID,
    "tts.voice_id": voiceId,
    "tts.avatar_id": avatarId,
    "tts.text_length": processed.length,
    "tts.output_format": "mp3_44100_128"
  }, async () => {
    try {
      ensureApiKey();
      const elevenlabs = new ElevenLabsClient({
        apiKey: process.env.ELEVENLABS_API_KEY,
      });

      const audioStream = await elevenlabs.textToSpeech.streamWithTimestamps(
        voiceId,
        {
          text: processed,
          modelId: MODEL_ID,
          outputFormat: "mp3_44100_128",
        },
      );

      for await (const chunk of audioStream) {

        if (chunk.alignment) {
          socket.emit("tts_stream_alignment", {
            characters: chunk.alignment.characters,
            start_seconds: chunk.alignment.characterStartTimesSeconds,
            end_seconds: chunk.alignment.characterEndTimesSeconds,
            avatarId,
          });
        }
        if (chunk.audioBase64) {
          socket.emit("tts_stream", {
            audio: chunk.audioBase64,
            avatarId,
          });
        }
      }

      return true;
    } catch (e) {
      logger.error('TTS streaming error', { error: e.message, avatarId, component: 'ttsSynth' });
      captureError(e, "tts", "synthesizeTTSStreaming", {
        avatar_id: avatarId,
        text_length: processed?.length,
        voice_id: await getPersonaVoiceId(avatarId),
      });
      return false;
    }
  });
}

/* ------------------------------------------------------------
 * Simple helper to stream LLM chunks to TTS.
 * Flushes to ElevenLabs once we detect a sentence boundary (. ! ?) or
 * the buffer exceeds 120 characters.
 * ---------------------------------------------------------- */
export function createStreamingTTSCallback(avatarId, socket) {
  let buffer = "";
  const SENTENCE_REGEX = /[.!?]\s*$/;
  
  // For Hedra, we want to batch more text together to reduce gaps
  const isHedra = socket.avatarSession && socket.avatarSession.provider === 'hedra';
  const MIN_BUFFER_SIZE = isHedra ? 300 : 120; // Larger buffer for Hedra to batch more sentences
  
  const flush = async () => {
    const txt = buffer.trim();
    if (!txt) return;
    buffer = "";
    try {
      await synthesizeTTSStreaming(txt, avatarId, socket);
    } catch (err) {
      logger.error('TTS flush error', { error: err.message, avatarId, component: 'ttsSynth' });
    }
  };

  return {
    /**
     * Processes a chunk of text from the LLM.
     * @param {string} chunk - The piece of text.
     */
    async onChunk(chunk) {
      buffer += chunk;
      
      // For Hedra, batch multiple sentences together before sending
      if (isHedra) {
        // Count sentences in buffer
        const sentences = (buffer.match(/[.!?]\s/g) || []).length;
        
        // Only flush if we have at least 2 complete sentences or buffer is getting large
        if ((sentences >= 2 && SENTENCE_REGEX.test(buffer)) || buffer.length >= MIN_BUFFER_SIZE) {
          await flush();
        }
      } else {
        // Normal behavior for non-Hedra (RPM avatars)
        if (buffer.length >= 120 || SENTENCE_REGEX.test(buffer)) {
          await flush();
        }
      }
    },

    /**
     * Flushes any remaining text in the buffer.
     */
    async onComplete() {
      await flush();
    },
  };
}
