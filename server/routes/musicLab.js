import express from 'express';
import multer from 'multer';
import pool from '../db/index.js';
import storageService from '../services/storage.js';
import fetch from 'node-fetch';
import { verifyJWTMiddleware } from '../middleware/auth.js';
import { synthesizeTTSStreaming } from '../pipeline/ttsSynth.js';
import falService from '../pipeline/falService.js';
const router = express.Router();

// copyAudioToPersistentStorage is now handled in falService.js

// Import LLM functions
import { generateMusicFeedback, generateMusicCompletionMessage, generateGestureLyrics } from '../pipeline/llmResponder.js';


// Configure multer for memory storage (we'll handle file upload via storage service)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB limit
  },
  fileFilter: (req, file, cb) => {
    const allowedTypes = [
      'audio/mp3', 'audio/mpeg', 'audio/wav', 'audio/wave', 
      'audio/ogg', 'audio/m4a', 'audio/mp4', 'audio/x-m4a'
    ];
    
    // Also check file extension as fallback
    const ext = file.originalname.toLowerCase().split('.').pop();
    const allowedExtensions = ['mp3', 'wav', 'ogg', 'm4a', 'mp4'];
    
    if (allowedTypes.includes(file.mimetype) || allowedExtensions.includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error(`Invalid file type: ${file.mimetype}. Only mp3, wav, ogg, m4a files are allowed.`));
    }
  }
});

// FAL.ai client is now configured in falService.js

// File upload endpoint - requires authentication
router.post('/upload', verifyJWTMiddleware, upload.single('audio'), async (req, res, next) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded' });
  }

  // Generate unique key for music lab uploads
  const timestamp = Date.now();
  const fileExt = req.file.originalname.split('.').pop();
  const key = `music-lab/${timestamp}-${Math.random().toString(36).substring(7)}.${fileExt}`;
  
  // Upload to our storage service first (local/S3)
  const publicUrl = await storageService.uploadFile(key, req.file.buffer, req.file.mimetype);
  
  // Then upload to FAL.ai storage for processing
  const falUrl = await falService.uploadToFalStorage(req.file.buffer);

  res.json({
    success: true,
    url: falUrl, // FAL URL for processing
    publicUrl, // Our storage URL for backup/reference
    filename: req.file.originalname,
    size: req.file.size
  });
});

// Reference audio upload endpoint - requires authentication
router.post('/upload-reference-audio', verifyJWTMiddleware, upload.single('audio'), async (req, res, next) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No audio file uploaded' });
  }

  // Generate unique key for reference audio uploads
  const timestamp = Date.now();
  const fileExt = req.file.originalname.split('.').pop();
  const key = `reference-audio/${timestamp}-${Math.random().toString(36).substring(7)}.${fileExt}`;
  
  // Upload to our storage service (local/S3)
  const publicUrl = await storageService.uploadFile(key, req.file.buffer, req.file.mimetype);
  
  // Also upload to FAL.ai storage for music generation
  const falUrl = await falService.uploadToFalStorage(req.file.buffer);

  res.json({
    success: true,
    url: publicUrl, // Return our storage URL for the frontend
    falUrl: falUrl, // FAL URL for music generation
    filename: req.file.originalname,
    size: req.file.size
  });
});

// Generate music from lyrics (non-blocking) - requires authentication
router.post('/generate-from-lyrics', verifyJWTMiddleware, async (req, res, next) => {
  const { lyrics, genres, referenceAudioUrl, sessionId, avatarId } = req.body;
  const userId = req.user.userId; // Get from JWT middleware

  // Validate input
  if (!lyrics || lyrics.length < 5) {
    return res.status(400).json({ error: 'Lyrics must be at least 5 characters long' });
  }

    // Get persona for feedback and music preferences
    const personaQuery = 'SELECT * FROM "AvatarPersona" WHERE id = $1';
    const personaResult = await pool.query(personaQuery, [avatarId]);
    const persona = personaResult.rows[0];

    if (!persona) {
      return res.status(404).json({ error: 'Avatar persona not found' });
    }

    // Use avatar's preferred genres if none provided, or merge with user selection
    let finalGenres = genres || [];
    if (persona.preferred_genres && persona.preferred_genres.length > 0) {
      if (finalGenres.length === 0) {
        // Use avatar's genres if user didn't specify any
        finalGenres = persona.preferred_genres;
      } else {
        // Merge user genres with avatar's preferred genres
        finalGenres = [...new Set([...finalGenres, ...persona.preferred_genres])];
      }
    }

    // Use avatar's audio reference if none provided, or shuffle from avatar's references
    let finalReferenceAudioUrl = referenceAudioUrl;
    if (!finalReferenceAudioUrl && persona.audio_references && persona.audio_references.length > 0) {
      // Shuffle and pick one of the avatar's audio references
      const shuffledReferences = [...persona.audio_references].sort(() => Math.random() - 0.5);
      finalReferenceAudioUrl = shuffledReferences[0];
    }

    // Generate avatar feedback
    const feedback = await generateMusicFeedback(avatarId, 'lyrics', lyrics, finalGenres);

    // Create a request ID for tracking
    const requestId = `lyrics-${Date.now()}-${Math.random().toString(36).substring(7)}`;

    // Create a consistent generating message ID so the frontend can remove it later
    const generatingMessageId = `music-gen-${requestId}`;

    // Save initial generation record
    const saveQuery = `
      INSERT INTO music_generations (
        user_id, avatar_id, session_id, generation_type,
        input_lyrics, input_genres, reference_audio_url,
        fal_request_id, status, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      RETURNING id
    `;
    
    const genreArray = Array.isArray(finalGenres) ? finalGenres : [finalGenres];
    const dbResult = await pool.query(saveQuery, [
      userId, // Use authenticated user ID
      avatarId,
      sessionId,
      'lyrics',
      lyrics,
      genreArray,
      finalReferenceAudioUrl,
      requestId,
      'pending',
      new Date()
    ]);

    const generationId = dbResult.rows[0].id;

    // Send feedback to main avatar chat system for TTS and conversation saving
    if (req.io && feedback) {
      const mediaNamespace = req.io.of('/media');
      mediaNamespace.emit('llm_response_complete', {
        fullResponse: feedback,
        sessionId,
        avatarId,
        userId,
        musicGeneration: {
          type: 'feedback',
          requestId,
          generationType: 'lyrics',
          lyrics,
          genres: genreArray,
          generatingMessageId: generatingMessageId
        }
      });

      // Stream the feedback via TTS so the avatar speaks it
      await synthesizeTTSStreaming(feedback, avatarId, {
        emit: (event, payload) => mediaNamespace.emit(event, payload)
      });
    }

    // Respond immediately with feedback
    res.json({
      success: true,
      requestId,
      generationId,
      feedback,
      generatingMessageId,
      status: 'started'
    });

  // Start async generation process
  processLyricsGeneration(requestId, generationId, userId, lyrics, finalGenres, finalReferenceAudioUrl, sessionId, avatarId, persona, req.io, generatingMessageId);
});

// Async function for lyrics generation processing
async function processLyricsGeneration(requestId, generationId, userId, lyrics, genres, referenceAudioUrl, sessionId, avatarId, persona, io, generatingMessageId) {
  try {
    // Update status to generating
    await pool.query(
      'UPDATE music_generations SET status = $1 WHERE id = $2',
      ['generating', generationId]
    );

    // Emit progress update to music lab namespace
    if (io) {
      const mediaNamespace = io.of('/media');
      mediaNamespace.to(sessionId).emit('music_generation_progress', {
        sessionId,
        requestId,
        status: 'generating',
        progress: 10
      });
    }

    // Use raw lyrics without genre formatting
    const formattedLyrics = lyrics;

    // Handle reference audio URL - upload to FAL storage if it's a localhost URL
    let finalReferenceAudioUrl = referenceAudioUrl;
    if (!finalReferenceAudioUrl) {
      finalReferenceAudioUrl = "https://fal.media/files/lion/OOTBTSlxKMH_E8H6hoSlb.mpga";
    } else if (finalReferenceAudioUrl.includes('localhost') || finalReferenceAudioUrl.includes('127.0.0.1')) {
      console.log('Reference audio is localhost URL, uploading to FAL storage...');
      try {
        // Fetch the audio file from our local server
        const response = await fetch(finalReferenceAudioUrl);
        if (!response.ok) {
          throw new Error(`Failed to fetch local audio: ${response.statusText}`);
        }
        
        const audioBuffer = Buffer.from(await response.arrayBuffer());
        
        // Upload to FAL storage
        const falUrl = await falService.uploadToFalStorage(audioBuffer);
        console.log('Uploaded reference audio to FAL storage:', falUrl);
        finalReferenceAudioUrl = falUrl;
      } catch (uploadError) {
        console.error('Failed to upload reference audio to FAL storage:', uploadError);
        // Fallback to default reference audio
        finalReferenceAudioUrl = "https://fal.media/files/lion/OOTBTSlxKMH_E8H6hoSlb.mpga";
      }
    } else if (!finalReferenceAudioUrl.startsWith('http')) {
      console.warn('Invalid reference audio URL format:', finalReferenceAudioUrl);
      finalReferenceAudioUrl = "https://fal.media/files/lion/OOTBTSlxKMH_E8H6hoSlb.mpga";
    }

    const input = {
      prompt: formattedLyrics,
      reference_audio_url: finalReferenceAudioUrl,
      duration: 30, // Add duration parameter
      top_k: 250, // Add top_k parameter
      top_p: 0.95, // Add top_p parameter
      temperature: 1.0 // Add temperature parameter
    };

    console.log('FAL AI input:', JSON.stringify(input, null, 2));
    console.log('Using reference audio URL:', finalReferenceAudioUrl);

    // Submit generation request using centralized falService
    console.log('Submitting to FAL AI with model: fal-ai/minimax-music');
    
    // Emit progress updates
    if (io) {
      const mediaNamespace = io.of('/media');
      mediaNamespace.to(sessionId).emit('music_generation_progress', {
        sessionId,
        requestId,
        status: 'generating',
        progress: 50
      });
    }

    // Use centralized falService for music generation - pass deconstructed input
    const result = await falService.generateMusicFromText(
      input.prompt,
      genres,
      sessionId,
      input.reference_audio_url,
      input.duration,
      input.top_k,
      input.top_p,
      input.temperature
    );

    console.log('Generation complete:', result.audioUrl);

    // Update database with completed status - audioUrl is already the persistent URL
    const finalAudioUrl = result.audioUrl;
    await pool.query(`
      UPDATE music_generations 
      SET status = $1, output_audio_url = $2, completed_at = $3
      WHERE id = $4
    `, ['completed', finalAudioUrl, new Date(), generationId]);

    // Generate completion message using LLM
    const completionMessage = await generateMusicCompletionMessage(avatarId, 'lyrics', lyrics, genres);

    // Send completion message to main avatar chat system for TTS and conversation saving
    if (io && completionMessage) {
      const mediaNamespace = io.of('/media');
      mediaNamespace.emit('llm_response_complete', {
        fullResponse: completionMessage,
        sessionId,
        avatarId,
        userId: null, // We don't have userId in this context, but that's okay
        musicGeneration: {
          type: 'completion',
          requestId,
          generationId,
          generationType: 'lyrics',
          audioUrl: finalAudioUrl,
          lyrics,
          genres,
          generatingMessageId
        }
      });

      // Stream completion TTS
      await synthesizeTTSStreaming(completionMessage, avatarId, {
        emit: (event, payload) => mediaNamespace.emit(event, payload)
      });

      // Emit music_ready so frontend can auto-play & lip-sync
      mediaNamespace.emit('music_ready', {
        audioUrl: finalAudioUrl,
        lyrics,
        avatarId,
        sessionId
      });
    }

    // Emit completion event with audio to music lab namespace
    if (io) {
      const mediaNamespace = io.of('/media');
      mediaNamespace.to(sessionId).emit('music_generation_completed', {
        sessionId,
        requestId,
        generationId,
        audioUrl: finalAudioUrl,
        title: `Generated Track - ${genres.join(', ')}`,
        completionMessage,
        lyrics,
        genres,
        generatingMessageId
      });
    }

  } catch (error) {
    console.error('Async lyrics generation failed:', error);
    console.error('Error details:', {
      status: error.status,
      body: error.body,
      message: error.message,
      stack: error.stack
    });
    
    // Update database with failed status
    await pool.query(
      'UPDATE music_generations SET status = $1, error_message = $2 WHERE id = $3',
      ['failed', error.message, generationId]
    );

    // Emit error event to music lab namespace
    if (io) {
      const mediaNamespace = io.of('/media');
      mediaNamespace.to(sessionId).emit('music_generation_failed', {
        sessionId,
        requestId,
        generationId,
        error: error.message
      });
    }
  }
}

// Remix existing audio - requires authentication
router.post('/remix-audio', verifyJWTMiddleware, async (req, res, next) => {
  const { audioFileUrl, genres, referenceAudioUrl, sessionId, avatarId } = req.body;
  const userId = req.user.userId; // Get from JWT middleware

  // Validate input
  if (!audioFileUrl) {
    return res.status(400).json({ error: 'Audio file URL is required' });
  }

    // Get persona for music preferences
    const personaQuery = 'SELECT * FROM "AvatarPersona" WHERE id = $1';
    const personaResult = await pool.query(personaQuery, [avatarId]);
    const persona = personaResult.rows[0];

    if (!persona) {
      return res.status(404).json({ error: 'Avatar persona not found' });
    }

    // Use avatar's preferred genres if none provided, or merge with user selection
    let finalGenres = genres || [];
    if (persona.preferred_genres && persona.preferred_genres.length > 0) {
      if (finalGenres.length === 0) {
        // Use avatar's genres if user didn't specify any
        finalGenres = persona.preferred_genres;
      } else {
        // Merge user genres with avatar's preferred genres
        finalGenres = [...new Set([...finalGenres, ...persona.preferred_genres])];
      }
    }

    // Use avatar's audio reference if none provided, or shuffle from avatar's references
    let finalReferenceAudioUrl = referenceAudioUrl;
    if (!finalReferenceAudioUrl && persona.audio_references && persona.audio_references.length > 0) {
      // Shuffle and pick one of the avatar's audio references
      const shuffledReferences = [...persona.audio_references].sort(() => Math.random() - 0.5);
      finalReferenceAudioUrl = shuffledReferences[0];
    }

    // Use ACE-Step audio-to-audio model for remixing
    const genreString = Array.isArray(finalGenres) ? finalGenres.join(', ') : (finalGenres || 'lofi, chill');
    
    const input = {
      audio_url: audioFileUrl,
      original_tags: genreString, // Describe the original audio
      tags: genreString // Target style for remix
    };

        // Submit request to queue for long-running ACE-Step processing with webhook
    const webhookUrl = `${process.env.SERVER_URL || 'http://localhost:3005'}/api/music-lab/webhook`;
    
    // Use direct HTTP request to queue.fal.run with webhook parameter
    const response = await fetch(`https://queue.fal.run/fal-ai/ace-step/audio-to-audio?fal_webhook=${encodeURIComponent(webhookUrl)}`, {
      method: 'POST',
      headers: {
        'Authorization': `Key ${process.env.FAL_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(input)
    });
    
    if (!response.ok) {
      throw new Error(`Queue submission failed: ${response.statusText}`);
    }
    
    const queueResult = await response.json();
    const request_id = queueResult.request_id;

    // Save to database with pending status
    const saveQuery = `
      INSERT INTO music_generations (
        user_id, avatar_id, session_id, generation_type,
        input_audio_url, input_genres, reference_audio_url,
        output_audio_url, fal_request_id, status, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      RETURNING id
    `;
    
    const genreArray = Array.isArray(finalGenres) ? finalGenres : [finalGenres];
    
    const dbResult = await pool.query(saveQuery, [
      userId, // Use authenticated user ID
      avatarId,
      sessionId,
      'remix',
      audioFileUrl,
      genreArray,
      finalReferenceAudioUrl,
      null, // No output URL yet
      request_id,
      'pending',
      new Date()
    ]);
    
  res.json({
    success: true,
    requestId: request_id,
    generationId: dbResult.rows[0].id,
    status: 'pending',
    message: 'Audio remix started. Use the status endpoint to check progress.'
  });
});

// Get generation status (for queue-based requests)
router.get('/status/:requestId', async (req, res, next) => {
  const { requestId } = req.params;
  
  // First check our database for status
  const dbQuery = `
    SELECT * FROM music_generations 
    WHERE fal_request_id = $1
  `;
  
  const dbResult = await pool.query(dbQuery, [requestId]);
  
  if (dbResult.rows.length === 0) {
    return res.status(404).json({ error: 'Generation not found' });
  }
  
  const generation = dbResult.rows[0];
  
  // If already completed or failed, return database status
  if (generation.status === 'completed') {
    return res.json({
      success: true,
      status: 'completed',
      audio: { url: generation.output_audio_url },
      requestId: requestId,
      generationId: generation.id
    });
  }
  
  if (generation.status === 'failed') {
    return res.json({
      success: true,
      status: 'failed',
      error: generation.error_message,
      requestId: requestId,
      generationId: generation.id
    });
  }
  
  // For pending/generating status, check FAL queue status
  try {
    // Determine model based on generation type
    const modelName = generation.generation_type === 'remix' 
      ? 'fal-ai/ace-step/audio-to-audio'
      : 'fal-ai/minimax-music';
      
    const falStatus = await falService.getQueueStatus(modelName, {
      requestId,
      logs: true
    });

    res.json({
      success: true,
      status: falStatus.status,
      logs: falStatus.logs,
      requestId: requestId,
      generationId: generation.id,
      dbStatus: generation.status
    });
    
  } catch (falError) {
    // If FAL status check fails, return database status
    console.warn('FAL status check failed:', falError.message);
    res.json({
      success: true,
      status: generation.status,
      requestId: requestId,
      generationId: generation.id,
      message: 'Status from database (FAL check failed)'
    });
  }
});

// Get generation result
router.get('/result/:requestId', async (req, res, next) => {
  const { requestId } = req.params;
  
  const result = await falService.getQueueResult('fal-ai/minimax-music', {
    requestId
  });

  res.json({
    success: true,
    audio: result.data.audio,
    requestId: result.requestId
  });
});

// Webhook endpoint to receive completion notifications from FAL.ai
router.post('/webhook', async (req, res, next) => {
  console.log('Webhook received:', JSON.stringify(req.body, null, 2));
  
  const { request_id, status, payload, error } = req.body;
  
  if (!request_id) {
    return res.status(400).json({ error: 'Missing request_id' });
  }

    // Find the generation record in database
    const findQuery = `
      SELECT * FROM music_generations 
      WHERE fal_request_id = $1
    `;
    
    const findResult = await pool.query(findQuery, [request_id]);
    
    if (findResult.rows.length === 0) {
      console.warn('No matching generation found for request_id:', request_id);
      return res.status(404).json({ error: 'Generation not found' });
    }

    const generation = findResult.rows[0];

    if (status === 'OK' && payload) {
      // Success - extract audio URL from payload
      const audioUrl = payload.audio_url || payload.audio?.url || payload.output_url;
      
      if (audioUrl) {
        // Update database with completed status and audio URL
        const updateQuery = `
          UPDATE music_generations 
          SET 
            status = 'completed',
            output_audio_url = $1,
            completed_at = $2,
            error_message = NULL
          WHERE fal_request_id = $3
        `;
        
        await pool.query(updateQuery, [audioUrl, new Date(), request_id]);
        
        console.log('Generation completed successfully:', request_id);
        
        // Emit WebSocket event to notify frontend
        if (req.io) {
          const mediaNamespace = req.io.of('/media');
          mediaNamespace.to(generation.session_id).emit('music_generation_completed', {
            sessionId: generation.session_id,
            requestId: request_id,
            generationId: generation.id,
            audioUrl: audioUrl,
            title: `Remixed Track - ${generation.input_genres?.join(', ') || 'Unknown'}`,
            completionMessage: "Your remixed track is ready! 🎵",
            generationType: 'remix'
          });
        }
        
      } else {
        console.error('No audio URL found in successful payload:', payload);
      }
      
    } else if (status === 'ERROR') {
      // Error - update database with failed status
      const updateQuery = `
        UPDATE music_generations 
        SET 
          status = 'failed',
          error_message = $1,
          completed_at = $2
        WHERE fal_request_id = $3
      `;
      
      const errorMessage = error || 'Unknown error occurred';
      await pool.query(updateQuery, [errorMessage, new Date(), request_id]);
      
      console.error('Generation failed:', request_id, errorMessage);
      
      // Emit WebSocket event to notify frontend of error
      if (req.io) {
        const mediaNamespace = req.io.of('/media');
        mediaNamespace.to(generation.session_id).emit('music_generation_failed', {
          sessionId: generation.session_id,
          requestId: request_id,
          generationId: generation.id,
          error: errorMessage
        });
      }
    }

  // Always respond with success to acknowledge webhook receipt
  res.status(200).json({ success: true });
});

// Generate gesture-based lyrics using LLM
router.post('/generate-gesture-lyrics', verifyJWTMiddleware, async (req, res) => {
  try {
    const { avatarId, musicContext = {} } = req.body;
    
    if (!avatarId) {
      return res.status(400).json({ error: 'Avatar ID is required' });
    }

    // Generate lyrics using LLM with persona and context
    const lyrics = await generateGestureLyrics(avatarId, musicContext);
    
    res.json({ lyrics });
  } catch (error) {
    console.error('Error generating gesture lyrics:', error);
    res.status(500).json({ 
      error: 'Failed to generate lyrics',
      details: error.message 
    });
  }
});

export default router; 