import { AccessToken, RoomServiceClient, DataPacket_Kind } from 'livekit-server-sdk';

// Initialize RoomServiceClient for sending data to rooms
let roomClient = null;

function getRoomClient() {
  if (!roomClient) {
    const host = process.env.LIVEKIT_WS_URL;
    const apiKey = process.env.LIVEKIT_API_KEY;
    const apiSecret = process.env.LIVEKIT_API_SECRET;
    
    if (!apiKey || !apiSecret) {
      throw new Error('LiveKit API key and secret must be provided');
    }
    
    roomClient = new RoomServiceClient(host, apiKey, apiSecret);
  }
  return roomClient;
}

export async function generateLiveKitToken(roomName, participantName) {
  const apiKey = process.env.LIVEKIT_API_KEY;
  const apiSecret = process.env.LIVEKIT_API_SECRET;

  if (!apiKey || !apiSecret) {
    throw new Error('LiveKit API key and secret must be provided');
  }

  const token = new AccessToken(apiKey, apiSecret, {
    identity: participantName,
    name: participantName,
  });

  // Grant permissions for the participant
  token.addGrant({
    room: roomName,
    roomJoin: true,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
  });

  return await token.toJwt();
}

export async function sendDataToRoom(roomName, data, destinationSids = []) {
  try {
    const client = getRoomClient();
    const encoder = new TextEncoder();
    const uint8Array = encoder.encode(data);
    
    await client.sendData(
      roomName,
      uint8Array,
      DataPacket_Kind.RELIABLE,
      destinationSids
    );
    
    console.log(`[LiveKit] Sent data to room ${roomName}: ${data.substring(0, 100)}...`);
  } catch (error) {
    console.error(`[LiveKit] Failed to send data to room ${roomName}:`, error.message);
    throw error;
  }
}

export function createRoomName(userId, avatarId) {
  return `room_${userId}_${avatarId}_${Date.now()}`;
}