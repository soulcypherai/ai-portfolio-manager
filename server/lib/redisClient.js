import Redis from 'ioredis';

const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
const redis = new Redis(redisUrl, {
  maxRetriesPerRequest: 3,
});

redis.on('error', (err) => {
  console.error('[Redis] connection error:', err);
});

// Create a dedicated subscriber client for pub/sub operations
// Regular redis client can't be used for pub/sub and normal operations simultaneously
export const redisSubscriber = new Redis(redisUrl, {
  maxRetriesPerRequest: 3,
});

redisSubscriber.on('error', (err) => {
  console.error('[Redis Subscriber] connection error:', err);
});

export default redis; 