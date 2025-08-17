import redis, { redisSubscriber } from '../lib/redisClient.js';
import { logger } from '../lib/cloudwatch-logger.js';
import { generateLLMResponse } from '../pipeline/llmResponder.js';
import { getAvatarPersona } from '../personas/config.js';

/**
 * Hedra LLM Bridge
 * Handles communication between Hedra Python agent and our Node.js LLM pipeline
 */
class HedraLLMBridge {
  constructor() {
    this.subscriber = redisSubscriber;
    this.publisher = redis;
    this.activeSubscriptions = new Map();
    
    // Set up the message handler once for all subscriptions
    this.setupMessageHandler();
  }

  setupMessageHandler() {
    this.subscriber.on('message', async (channel, message) => {
      // Extract sessionId from channel name
      const match = channel.match(/^hedra:user_message:(.+)$/);
      if (!match) return;
      
      const sessionId = match[1];
      const subscriptionInfo = this.activeSubscriptions.get(sessionId);
      
      if (!subscriptionInfo) {
        logger.warn('Received message for unknown session', {
          sessionId,
          channel,
          component: 'hedraLLMBridge'
        });
        return;
      }
      
      try {
        const data = JSON.parse(message);
        logger.info('Received message from Hedra agent', {
          sessionId,
          userMessage: data.user_message,
          component: 'hedraLLMBridge'
        });

        // Get avatar persona
        const persona = await getAvatarPersona(subscriptionInfo.avatarId);
        
        // Generate LLM response using our existing pipeline
        const llmResponse = await generateLLMResponse(
          data.user_message,
          [], // message history - could be fetched from Redis if needed
          persona.systemPrompt || 'You are a helpful assistant.',
          subscriptionInfo.userId,
          subscriptionInfo.avatarId
        );

        logger.info('Generated LLM response for Hedra', {
          sessionId,
          responseLength: llmResponse.length,
          component: 'hedraLLMBridge'
        });

        // Send response back to Hedra agent via Redis
        const responseKey = `hedra:llm_response:${sessionId}`;
        await this.publisher.set(
          responseKey,
          JSON.stringify({
            response: llmResponse,
            timestamp: Date.now()
          }),
          'EX',
          30 // Expire after 30 seconds
        );

        logger.info('Sent LLM response to Hedra agent', {
          sessionId,
          responseKey,
          component: 'hedraLLMBridge'
        });

      } catch (error) {
        logger.error('Error processing Hedra message', {
          error: error.message,
          sessionId,
          channel,
          component: 'hedraLLMBridge'
        });
      }
    });
  }

  /**
   * Start listening for messages from a Hedra session
   */
  async startListening(sessionId, avatarId, userId) {
    try {
      // Subscribe to the channel for this session
      const channel = `hedra:user_message:${sessionId}`;
      
      logger.info('Starting Hedra LLM bridge listener', {
        sessionId,
        channel,
        avatarId,
        component: 'hedraLLMBridge'
      });

      // Store subscription info BEFORE subscribing
      this.activeSubscriptions.set(sessionId, {
        avatarId,
        userId,
        channel
      });

      // Subscribe to Redis channel
      await this.subscriber.subscribe(channel);
      
      logger.info('Subscribed to Hedra channel', {
        sessionId,
        channel,
        component: 'hedraLLMBridge'
      });

      return true;
    } catch (error) {
      logger.error('Error starting Hedra listener', {
        error: error.message,
        sessionId,
        component: 'hedraLLMBridge'
      });
      throw error;
    }
  }

  /**
   * Stop listening for messages from a Hedra session
   */
  async stopListening(sessionId) {
    try {
      const subscription = this.activeSubscriptions.get(sessionId);
      if (!subscription) {
        logger.warn('No active subscription found for session', {
          sessionId,
          component: 'hedraLLMBridge'
        });
        return;
      }

      // Unsubscribe from the specific channel only
      // Note: unsubscribe() without args would unsubscribe from ALL channels
      await this.subscriber.unsubscribe(subscription.channel);
      
      // Remove from active subscriptions
      this.activeSubscriptions.delete(sessionId);

      logger.info('Stopped Hedra LLM bridge listener', {
        sessionId,
        channel: subscription.channel,
        component: 'hedraLLMBridge'
      });

    } catch (error) {
      logger.error('Error stopping Hedra listener', {
        error: error.message,
        sessionId,
        component: 'hedraLLMBridge'
      });
    }
  }

  /**
   * Clean up all subscriptions
   */
  async cleanup() {
    try {
      // Unsubscribe from all channels
      for (const [sessionId, subscription] of this.activeSubscriptions) {
        await this.subscriber.unsubscribe(subscription.channel);
      }
      
      this.activeSubscriptions.clear();
      
      logger.info('Cleaned up all Hedra LLM bridge subscriptions', {
        component: 'hedraLLMBridge'
      });
    } catch (error) {
      logger.error('Error cleaning up Hedra bridge', {
        error: error.message,
        component: 'hedraLLMBridge'
      });
    }
  }
}

// Export singleton instance
export const hedraLLMBridge = new HedraLLMBridge();
export default hedraLLMBridge;