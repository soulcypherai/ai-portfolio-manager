import fetch from 'node-fetch';
import FormData from 'form-data';
import pool from '../db/index.js';
import { logger } from '../lib/cloudwatch-logger.js';

const HEDRA_API_KEY = process.env.HEDRA_API_KEY;
const HEDRA_API_URL = 'https://api.hedra.com';

/**
 * Hedra Avatar Service
 * Handles creation and management of Hedra avatars
 */
class HedraAvatarService {
  /**
   * Create a new Hedra avatar from an image (REQUIRED)
   * @param {Buffer|string} imageData - Image buffer or base64 string (REQUIRED)
   * @param {string} contentType - MIME type of the image
   * @returns {Promise<{avatarId: string, createdAt: string}>}
   */
  async createAvatar(imageData, contentType = 'image/png') {
    if (!HEDRA_API_KEY) {
      throw new Error('HEDRA_API_KEY not configured');
    }

    if (!imageData) {
      throw new Error('Image data is required to create a Hedra avatar');
    }

    try {
      // Step 1: Create a new asset
      logger.info('Creating new Hedra asset', { component: 'hedraAvatarService' });
      
      const createResponse = await fetch(`${HEDRA_API_URL}/web-app/public/assets`, {
        method: 'POST',
        headers: {
          'X-API-Key': HEDRA_API_KEY,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ 
          type: 'image',
          name: `avatar_${Date.now()}`
        })
      });

      if (!createResponse.ok) {
        const errorText = await createResponse.text();
        throw new Error(`Failed to create Hedra asset: ${createResponse.status} - ${errorText}`);
      }

      const avatarData = await createResponse.json();
      logger.info('Hedra asset created', { 
        assetId: avatarData.id,
        component: 'hedraAvatarService' 
      });

      // Step 2: Upload the image (ALWAYS REQUIRED)
      // Convert base64 to buffer if needed
      const imageBuffer = typeof imageData === 'string' 
        ? Buffer.from(imageData, 'base64')
        : imageData;

      // Create FormData for multipart upload
      const formData = new FormData();
      formData.append('file', imageBuffer, {
        filename: 'avatar.png',
        contentType: contentType
      });

      const uploadResponse = await fetch(`${HEDRA_API_URL}/web-app/public/assets/${avatarData.id}/upload`, {
        method: 'POST',
        headers: {
          'X-API-Key': HEDRA_API_KEY,
          ...formData.getHeaders()
        },
        body: formData
      });

      if (!uploadResponse.ok) {
        const errorText = await uploadResponse.text();
        throw new Error(`Failed to upload image to Hedra: ${uploadResponse.status} - ${errorText}`);
      }

      logger.info('Image uploaded to Hedra successfully', {
        avatarId: avatarData.id,
        component: 'hedraAvatarService'
      });

      return {
        avatarId: avatarData.id,
        createdAt: avatarData.created_at,
        fullResponse: avatarData
      };

    } catch (error) {
      logger.error('Error creating Hedra avatar', {
        error: error.message,
        component: 'hedraAvatarService'
      });
      throw error;
    }
  }

  /**
   * Create avatar from URL
   * @param {string} imageUrl - URL of the image to use (REQUIRED)
   * @returns {Promise<{avatarId: string}>}
   */
  async createAvatarFromUrl(imageUrl) {
    if (!imageUrl) {
      throw new Error('Image URL is required to create a Hedra avatar');
    }

    try {
      // Fetch the image from URL
      const imageResponse = await fetch(imageUrl);
      if (!imageResponse.ok) {
        throw new Error(`Failed to fetch image from URL: ${imageUrl}`);
      }

      const imageBuffer = await imageResponse.buffer();
      const contentType = imageResponse.headers.get('content-type') || 'image/png';

      return await this.createAvatar(imageBuffer, contentType);
    } catch (error) {
      logger.error('Error creating Hedra avatar from URL', {
        error: error.message,
        imageUrl,
        component: 'hedraAvatarService'
      });
      throw error;
    }
  }

  /**
   * Update persona with Hedra avatar ID
   * @param {string} personaId - The persona ID to update
   * @param {string} hedraAvatarId - The Hedra avatar ID
   * @param {string} imageUrl - The image URL used for the avatar
   */
  async updatePersonaWithHedraAvatar(personaId, hedraAvatarId, imageUrl) {
    const client = await pool.connect();
    
    try {
      await client.query('BEGIN');

      // Get current hedra_config
      const currentResult = await client.query(
        'SELECT hedra_config FROM "AvatarPersona" WHERE id = $1',
        [personaId]
      );

      if (currentResult.rows.length === 0) {
        throw new Error('Persona not found');
      }

      const currentConfig = currentResult.rows[0].hedra_config || {};
      
      // Update hedra_config with avatar ID
      const updatedConfig = {
        ...currentConfig,
        avatar_id: hedraAvatarId,
        avatarImageUrl: imageUrl,
        createdAt: new Date().toISOString()
      };

      // Update the persona
      await client.query(
        `UPDATE "AvatarPersona" 
         SET hedra_config = $1,
             updated_at = NOW()
         WHERE id = $2`,
        [JSON.stringify(updatedConfig), personaId]
      );

      await client.query('COMMIT');

      logger.info('Updated persona with Hedra avatar', {
        personaId,
        hedraAvatarId,
        component: 'hedraAvatarService'
      });

      return updatedConfig;
    } catch (error) {
      await client.query('ROLLBACK');
      logger.error('Error updating persona with Hedra avatar', {
        error: error.message,
        personaId,
        hedraAvatarId,
        component: 'hedraAvatarService'
      });
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Check if a persona has a Hedra avatar configured
   * @param {string} personaId - The persona ID to check
   * @returns {Promise<{hasAvatar: boolean, avatarId?: string, imageUrl?: string}>}
   */
  async checkHedraAvatar(personaId) {
    try {
      const result = await pool.query(
        'SELECT hedra_config, provider FROM "AvatarPersona" WHERE id = $1',
        [personaId]
      );

      if (result.rows.length === 0) {
        return { hasAvatar: false };
      }

      const hedraConfig = result.rows[0].hedra_config || {};
      const provider = result.rows[0].provider;
      const avatarId = hedraConfig.avatar_id;

      return {
        hasAvatar: !!avatarId,
        avatarId: avatarId,
        imageUrl: hedraConfig.avatarImageUrl,
        provider: provider,
        config: hedraConfig
      };
    } catch (error) {
      logger.error('Error checking Hedra avatar', {
        error: error.message,
        personaId,
        component: 'hedraAvatarService'
      });
      throw error;
    }
  }

  /**
   * Delete/regenerate Hedra avatar for a persona
   * Useful when user wants to upload a different image
   * @param {string} personaId - The persona ID
   */
  async clearHedraAvatar(personaId) {
    const client = await pool.connect();
    
    try {
      await client.query('BEGIN');

      // Clear hedra_config but keep other settings
      const currentResult = await client.query(
        'SELECT hedra_config FROM "AvatarPersona" WHERE id = $1',
        [personaId]
      );

      if (currentResult.rows.length === 0) {
        throw new Error('Persona not found');
      }

      const currentConfig = currentResult.rows[0].hedra_config || {};
      
      // Remove avatar-specific fields but keep other config
      delete currentConfig.avatar_id;
      delete currentConfig.avatarImageUrl;
      delete currentConfig.createdAt;

      // Update the persona - also reset provider to 'rpm' if it was 'hedra'
      await client.query(
        `UPDATE "AvatarPersona" 
         SET hedra_config = $1,
             provider = CASE WHEN provider = 'hedra' THEN 'rpm' ELSE provider END,
             updated_at = NOW()
         WHERE id = $2`,
        [JSON.stringify(currentConfig), personaId]
      );

      await client.query('COMMIT');

      logger.info('Cleared Hedra avatar from persona', {
        personaId,
        component: 'hedraAvatarService'
      });

      return { success: true };
    } catch (error) {
      await client.query('ROLLBACK');
      logger.error('Error clearing Hedra avatar', {
        error: error.message,
        personaId,
        component: 'hedraAvatarService'
      });
      throw error;
    } finally {
      client.release();
    }
  }
}

// Export singleton instance
export const hedraAvatarService = new HedraAvatarService();
export default hedraAvatarService;