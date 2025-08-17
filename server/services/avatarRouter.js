import pool from '../db/index.js';
import { businessAlerts } from '../lib/alerting.js';
import { logger } from '../lib/cloudwatch-logger.js';
import { generateLiveKitToken } from '../livekit/client.js';
import redisClient from '../lib/redisClient.js';
import { v4 as uuidv4 } from 'uuid';
import { RoomServiceClient } from 'livekit-server-sdk';

/**
 * Avatar Router Service
 * Routes avatar sessions between RPM and Hedra providers
 */
export class AvatarRouter {
  constructor() {
    this.redisClient = redisClient;
    
    // Initialize LiveKit RoomService
    const apiKey = process.env.LIVEKIT_API_KEY || 'devkey';
    const apiSecret = process.env.LIVEKIT_API_SECRET || 'devsecret';
    const livekitHost = process.env.LIVEKIT_HTTP_URL || process.env.LIVEKIT_HOST || 'http://localhost:7881';
    
    // Extract HTTP URL from WebSocket URL if needed
    const httpUrl = livekitHost.replace('ws://', 'http://').replace('wss://', 'https://');
    // Derive WS URL from HTTP if needed (used by browsers to connect)
    this.wsUrl = livekitHost.startsWith('ws')
      ? livekitHost
      : httpUrl.replace('https://', 'wss://').replace('http://', 'ws://');
    
    logger.info('Initializing LiveKit RoomService', {
      httpUrl,
      wsUrl: this.wsUrl,
      apiKey: apiKey.substring(0, 6) + '...',
      component: 'avatarRouter'
    });
    
    this.roomService = new RoomServiceClient(httpUrl, apiKey, apiSecret);
  }

  /**
   * Create a new avatar session based on provider type
   */
  async createSession(avatarId, userId, clientIp = null) {
    try {
      // Get avatar configuration from database
      const avatar = await this.getAvatar(avatarId);
      
      if (!avatar) {
        throw new Error(`Avatar not found: ${avatarId}`);
      }

      // Check if user has sufficient credits for Hedra
      if (avatar.provider === 'hedra') {
        const hasCredits = await this.checkUserCredits(userId);
        if (!hasCredits) {
          logger.warn('User has insufficient credits for Hedra', { userId, avatarId });
          // Fallback to RPM if configured
          if (avatar.fallback_to_rpm) {
            avatar.provider = 'rpm';
          } else {
            throw new Error('Insufficient credits for Hedra avatar');
          }
        }
      }

      // Create session based on provider
      switch (avatar.provider) {
        case 'rpm':
          return await this.createRPMSession(avatar, userId, clientIp);
        case 'hedra':
          return await this.createHedraSession(avatar, userId, clientIp);
        default:
          throw new Error(`Unknown avatar provider: ${avatar.provider}`);
      }
    } catch (error) {
      logger.error('Error creating avatar session', { 
        error: error.message, 
        avatarId, 
        userId,
        component: 'avatarRouter' 
      });
      throw error;
    }
  }

  /**
   * Get avatar configuration from database
   */
  async getAvatar(avatarId) {
    const result = await pool.query(
      `SELECT 
        id, 
        name, 
        provider, 
        system_prompt,
        voice_id,
        model_uri,
        image_url,
        hedra_config,
        fallback_to_rpm,
        cost_per_minute
      FROM "AvatarPersona" 
      WHERE id = $1`,
      [avatarId]
    );
    
    return result.rows[0];
  }

  /**
   * Create RPM avatar session
   */
  async createRPMSession(avatar, userId, clientIp) {
    const sessionId = uuidv4();
    const roomName = `rpm_${sessionId}`;
    
    // Generate LiveKit token for RPM
    const token = await generateLiveKitToken(roomName, userId);

    // Store session metadata in Redis
    await this.storeSessionMetadata(sessionId, {
      provider: 'rpm',
      avatarId: avatar.id,
      userId,
      roomName,
      startTime: Date.now(),
      clientIp,
      status: 'active'
    });

    // Log session creation
    await this.logSessionStart(sessionId, userId, avatar.id, 'rpm');

    return {
      provider: 'rpm',
      sessionId,
      roomName,
      token,
      avatarData: {
        id: avatar.id,
        name: avatar.name,
        systemPrompt: avatar.system_prompt,
        voiceId: avatar.voice_id,
        modelUrl: avatar.model_uri
      }
    };
  }

  /**
   * Create Hedra avatar session
   */
  async createHedraSession(avatar, userId, clientIp, callSessionId = null) {
    const sessionId = uuidv4();
    const roomName = `hedra_${sessionId}`;
    
    // Create room with metadata for Hedra agent
    logger.info('Preparing Hedra session metadata', {
      avatarId: avatar.id,
      hasImageUrl: !!avatar.image_url,
      imageUrl: avatar.image_url,
      hasHedraConfig: !!avatar.hedra_config,
      hedraConfig: avatar.hedra_config,
      component: 'avatarRouter'
    });
    
    // Convert image to base64 if we have a URL
    let avatarImageBase64 = null;
    const imageUrl = avatar.image_url || avatar.hedra_config?.avatarImageUrl;
    if (imageUrl) {
      try {
        // If it's a local URL, read from filesystem
        if (imageUrl.includes('localhost') || imageUrl.includes('127.0.0.1')) {
          const fs = await import('fs/promises');
          const path = await import('path');
          // Extract path from URL (e.g., /uploads/avatar-images/admin/1753946946633.png)
          const urlPath = imageUrl.split('/uploads/')[1];
          if (urlPath) {
            const filePath = path.join(process.cwd(), 'uploads', urlPath);
            try {
              const imageBuffer = await fs.readFile(filePath);
              avatarImageBase64 = imageBuffer.toString('base64');
              logger.info('Converted local image to base64', {
                filePath,
                base64Length: avatarImageBase64.length,
                component: 'avatarRouter'
              });
            } catch (err) {
              logger.warn('Failed to read local image file', {
                filePath,
                error: err.message,
                component: 'avatarRouter'
              });
            }
          }
        } else {
          // For external URLs, fetch and convert
          try {
            const response = await fetch(imageUrl);
            if (response.ok) {
              const buffer = await response.arrayBuffer();
              avatarImageBase64 = Buffer.from(buffer).toString('base64');
              logger.info('Fetched and converted external image to base64', {
                imageUrl,
                base64Length: avatarImageBase64.length,
                component: 'avatarRouter'
              });
            }
          } catch (err) {
            logger.warn('Failed to fetch external image', {
              imageUrl,
              error: err.message,
              component: 'avatarRouter'
            });
          }
        }
      } catch (error) {
        logger.error('Error processing avatar image', {
          error: error.message,
          imageUrl,
          component: 'avatarRouter'
        });
      }
    }
    
    const roomMetadata = {
      avatarId: avatar.id,
      userId,
      sessionId,
      systemPrompt: avatar.system_prompt,
      voiceId: avatar.voice_id || process.env.DEFAULT_HEDRA_VOICE_ID,
      avatarImageBase64,  // Send base64 instead of URL
      hedraAvatarId: avatar.hedra_config?.avatar_id || null  // This is the Hedra-specific avatar ID
    };
    
    try {
      logger.info('Creating LiveKit room with metadata', {
        roomName,
        metadataSize: JSON.stringify(roomMetadata).length,
        metadataKeys: Object.keys(roomMetadata),
        avatarImageUrl: roomMetadata.avatarImageUrl,
        hedraAvatarId: roomMetadata.hedraAvatarId,
        component: 'avatarRouter'
      });
      
      // Create room with metadata
      await this.roomService.createRoom({
        name: roomName,
        emptyTimeout: 600,
        maxParticipants: 2,
        metadata: JSON.stringify(roomMetadata)
      });
      
      logger.info('LiveKit room created successfully', {
        roomName,
        component: 'avatarRouter'
      });
    } catch (error) {
      // Room might already exist, which is okay
      if (error.message?.includes('already exists')) {
        logger.info('Room already exists, updating metadata', {
          roomName,
          component: 'avatarRouter'
        });
        // Update metadata for existing room
        await this.roomService.updateRoomMetadata(roomName, JSON.stringify(roomMetadata));
      } else {
        throw error;
      }
    }
    
    // Generate LiveKit token for Hedra
    const token = await generateLiveKitToken(roomName, userId);

    // Store session metadata in Redis
    await this.storeSessionMetadata(sessionId, {
      provider: 'hedra',
      avatarId: avatar.id,
      userId,
      roomName,
      startTime: Date.now(),
      clientIp,
      status: 'active',
      costPerMinute: avatar.cost_per_minute || 0.05,
      systemPrompt: avatar.system_prompt,
      voiceId: avatar.voice_id || process.env.DEFAULT_HEDRA_VOICE_ID,
      callSessionId // Store the callSessionId if provided
    });
    
    // Also store room->session mapping for agent lookup
    await this.redisClient.set(`room:${roomName}`, sessionId, 'EX', 86400);

    // Wait a bit to ensure room is fully created
    await new Promise(resolve => setTimeout(resolve, 500));
    
    // Notify Python agent about new session via Redis pub/sub
    await this.notifyHedraAgent(sessionId, roomName, avatar, userId);

    // Log session creation
    await this.logSessionStart(sessionId, userId, avatar.id, 'hedra');

    return {
      provider: 'hedra',
      sessionId,
      roomName,
      token,
      wsUrl: this.wsUrl,
      avatarData: {
        id: avatar.id,
        name: avatar.name,
        hedraAvatarId: avatar.hedra_config?.avatarId,
        voiceId: avatar.hedra_config?.voiceId || avatar.voice_id
      }
    };
  }

  /**
   * Check if user has sufficient credits
   */
  async checkUserCredits(userId) {
    const result = await pool.query(
      'SELECT credits FROM "User" WHERE id = $1',
      [userId]
    );
    
    const credits = result.rows[0]?.credits || 0;
    const minimumCredits = 5; // Minimum credits required for Hedra session
    
    return credits >= minimumCredits;
  }

  /**
   * Store session metadata in Redis
   */
  async storeSessionMetadata(sessionId, metadata) {
    const key = `session:${sessionId}`;
    await this.redisClient.set(key, JSON.stringify(metadata), 'EX', 86400); // 24 hour expiry
  }

  /**
   * Notify Hedra Python agent about new session
   */
  async notifyHedraAgent(sessionId, roomName, avatar, userId) {
    const message = {
      type: 'new_session',
      sessionId,
      roomName,
      avatarId: avatar.id,
      userId,
      hedraConfig: avatar.hedra_config,
      systemPrompt: avatar.system_prompt,
      timestamp: Date.now()
    };

    await this.redisClient.publish('hedra:sessions', JSON.stringify(message));
  }

  /**
   * Log session start in database
   */
  async logSessionStart(sessionId, userId, avatarId, provider) {
    await pool.query(
      `INSERT INTO "CallSession" 
      (id, user_id, avatar_id, avatar_provider, started_at) 
      VALUES ($1, $2, $3, $4, NOW())`,
      [sessionId, userId, avatarId, provider]
    );
  }


  /**
   * Get session metadata from Redis
   */
  async getSessionMetadata(sessionId) {
    const key = `session:${sessionId}`;
    const data = await this.redisClient.get(key);
    return data ? JSON.parse(data) : null;
  }

  /**
   * Update session metadata in Redis
   */
  async updateSessionMetadata(sessionId, updates) {
    const metadata = await this.getSessionMetadata(sessionId);
    if (!metadata) {
      logger.warn('Session not found for update', { sessionId, component: 'avatarRouter' });
      return false;
    }
    
    const updatedMetadata = { ...metadata, ...updates };
    await this.storeSessionMetadata(sessionId, updatedMetadata);
    return true;
  }

  /**
   * Deduct credits from user account
   */
  async deductCredits(userId, amount, sessionId) {
    const client = await pool.connect();
    
    try {
      await client.query('BEGIN');
      
      // Update user balance
      await client.query(
        'UPDATE "User" SET credits = credits - $1, updated_at = NOW() WHERE id = $2',
        [amount, userId]
      );
      
      // Log transaction
      await client.query(
        `INSERT INTO "CreditTransaction" 
        (user_id, type, amount, description, call_session_id) 
        VALUES ($1, $2, $3, $4, $5)`,
        [userId, 'usage', -amount, 'Hedra avatar session', sessionId]
      );
      
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Get active sessions for monitoring
   */
  async getActiveSessions() {
    const keys = await this.redisClient.keys('session:*');
    const sessions = [];

    for (const key of keys) {
      const data = await this.redisClient.get(key);
      if (data) {
        const session = JSON.parse(data);
        if (session.status === 'active') {
          sessions.push({
            ...session,
            currentDuration: Date.now() - session.startTime
          });
        }
      }
    }

    return sessions;
  }

  /**
   * End an avatar session
   */
  async endSession(sessionId) {
    try {
      const metadata = await this.getSessionMetadata(sessionId);
      if (!metadata) {
        logger.warn('Session not found for ending', { sessionId, component: 'avatarRouter' });
        return { success: false, message: 'Session not found' };
      }

      const duration = Math.floor((Date.now() - metadata.startTime) / 1000); // in seconds
      const cost = (duration / 60) * (metadata.costPerMinute || 0.05);

      // Provider-specific cleanup
      if (metadata.provider === 'hedra') {
        try {
          // Delete the room in LiveKit
          if (metadata.roomName) {
            await this.roomService.deleteRoom(metadata.roomName);
            logger.info('Deleted LiveKit room for Hedra session', { 
              roomName: metadata.roomName,
              sessionId,
              component: 'avatarRouter' 
            });
          }

          // Remove room mapping
          await this.redisClient.del(`room:${metadata.roomName}`);
          
          // Note: The Hedra agent should handle terminating the avatar session
          // when the LiveKit room is deleted
        } catch (error) {
          logger.error('Error during Hedra session cleanup', { 
            error: error.message, 
            sessionId,
            component: 'avatarRouter' 
          });
        }
      }

      // Update session status in Redis
      metadata.status = 'ended';
      metadata.endTime = Date.now();
      metadata.duration = duration;
      metadata.totalCost = cost;
      await this.storeSessionMetadata(sessionId, metadata);

      // Update database
      await pool.query(
        `UPDATE "CallSession" 
         SET ended_at = NOW(), 
             duration_seconds = $1,
             session_cost = $2,
             updated_at = NOW()
         WHERE id = $3`,
        [duration, cost, metadata.callSessionId]
      );

      // Clean up Redis after a delay (keep for debugging)
      setTimeout(async () => {
        await this.redisClient.del(`session:${sessionId}`);
      }, 300000); // 5 minutes

      logger.info('Session ended successfully', {
        sessionId,
        provider: metadata.provider,
        duration,
        cost,
        component: 'avatarRouter'
      });

      return {
        success: true,
        sessionId,
        duration,
        cost,
        provider: metadata.provider
      };
    } catch (error) {
      logger.error('Error ending session', { 
        error: error.message, 
        sessionId,
        component: 'avatarRouter' 
      });
      throw error;
    }
  }

  /**
   * Handle cost limit reached
   */
  async handleCostLimitReached(sessionId) {
    try {
      // End the session
      await this.endSession(sessionId);
      
      // Notify user
      const metadata = await this.getSessionMetadata(sessionId);
      if (metadata) {
        await businessAlerts.sendCostLimitAlert({
          userId: metadata.userId,
          sessionId,
          provider: metadata.provider
        });
      }
    } catch (error) {
      logger.error('Error handling cost limit', { 
        error: error.message, 
        sessionId,
        component: 'avatarRouter' 
      });
    }
  }
}

// Export singleton instance
export default new AvatarRouter();