#!/usr/bin/env python3
"""
Hedra LiveKit Agent - Using external LLM from backend
"""

import logging
import os
import json
import asyncio
from dotenv import load_dotenv
import aiohttp
from typing import Optional

from livekit.agents import Agent, AgentSession, JobContext, WorkerOptions, WorkerType, cli, llm
from livekit.plugins import hedra, openai, elevenlabs, silero
from livekit import rtc

logger = logging.getLogger("hedra-avatar")
logger.setLevel(logging.INFO)

load_dotenv()


# ExternalLLM class removed - we now receive text messages directly from backend

class ExternalLLM(llm.LLM):
    """A dummy LLM for Hedra - all responses come via LiveKit data packets from backend"""
    
    def __init__(self, room_name: str, session_id: str):
        super().__init__()
        self.room_name = room_name
        self.session_id = session_id
    
    def chat(self, chat_ctx, tools=None, tool_choice=None, conn_options=None, **kwargs):
        """Return a stream that doesn't generate responses (they come from backend via data packets)"""
        logger.info(f"ExternalLLM.chat called for session {self.session_id}")
        
        # Extract user message for logging
        user_message = ""
        try:
            if chat_ctx:
                messages = chat_ctx.items if hasattr(chat_ctx, 'items') else []
                for msg in reversed(messages):
                    if hasattr(msg, 'role') and msg.role == "user":
                        if hasattr(msg, 'content'):
                            if isinstance(msg.content, list):
                                user_message = ' '.join(str(item) for item in msg.content if item is not None)
                            else:
                                user_message = str(msg.content) if msg.content is not None else ""
                        else:
                            user_message = str(msg)
                        if user_message:
                            break
        except Exception as e:
            logger.error(f"Error extracting user message: {e}")
            user_message = "Unknown"
        
        logger.info(f"User said (will be processed by backend): {user_message}")
        
        class ExternalResponseStream(llm.LLMStream):
            def __init__(self, llm_instance, chat_ctx, tools, conn_options, user_message):
                super().__init__(
                    llm=llm_instance,
                    chat_ctx=chat_ctx,
                    tools=tools or [],
                    conn_options=conn_options
                )
                self._user_message = user_message
                self._llm_instance = llm_instance
            
            async def _run(self):
                logger.info("ExternalResponseStream._run() called - waiting for backend response via data packet")
                
                # Don't generate any response here - it will come from backend via data packets
                # Just send an empty response to prevent agent from hanging
                # The actual response will be spoken via session.say() when data packet arrives
                
                # Send minimal response to satisfy the agent framework
                chunk = llm.ChatChunk(
                    id=f"external-{asyncio.get_event_loop().time()}",
                    delta=llm.ChoiceDelta(
                        role="assistant",
                        content=""  # Empty content - real response comes via data packet
                    )
                )
                
                self._event_ch.send_nowait(chunk)
        
        stream = ExternalResponseStream(self, chat_ctx, tools, conn_options, user_message)
        return stream

async def entrypoint(ctx: JobContext):
    """Main entry point for Hedra agent"""
    print(f"[HEDRA ENTRYPOINT] Called for room: {ctx.room.name}")
    
    try:
        # Connect to the room first to ensure we get the latest metadata
        logger.info(f"Connecting to room: {ctx.room.name}")
        await ctx.connect()
        logger.info(f"Connected to room, metadata available: {ctx.room.metadata is not None}")
        
        # Extract session ID from room name or metadata
        session_id = None
        session_metadata = {}
        
        # Parse room metadata for additional configuration
        room_metadata = {}
        if ctx.room.metadata:
            try:
                logger.info(f"Metadata type: {type(ctx.room.metadata)}")
                room_metadata = json.loads(ctx.room.metadata)
            except Exception as e:
                logger.error(f"Failed to parse room metadata: {e}")
                logger.error(f"Raw metadata was: {ctx.room.metadata}")
        else:
            logger.warning(f"No room metadata found for room: {ctx.room.name}")
        
        # Extract configuration from both Redis and room metadata (Redis takes priority)
        session_id = session_id or room_metadata.get("sessionId", ctx.room.name)
        # Try to get avatar ID from room metadata first, which comes from database hedra_config
        hedra_avatar_id = room_metadata.get("hedraAvatarId") or room_metadata.get("avatarId")
        voice_id = session_metadata.get("voiceId") or room_metadata.get("voiceId")
        system_prompt = session_metadata.get("systemPrompt") or room_metadata.get("systemPrompt")
        
        logger.info(f"Configuration - Session: {session_id}, Avatar ID: {hedra_avatar_id}")
        
        # Create TTS instance
        tts = elevenlabs.TTS(
            voice_id=voice_id,
            model="eleven_turbo_v2_5"
        )
        
        # Create external LLM instance (text messages will come from backend)
        external_llm = ExternalLLM(ctx.room.name, session_id)
        
        # Create session with external LLM but no STT (audio transcribed in backend)
        session = AgentSession(
            llm=external_llm,
            tts=tts,
        )
        
        # Create Hedra avatar using avatar ID only
        if not hedra_avatar_id:
            logger.error("No Hedra avatar ID provided")
            raise Exception("Hedra avatar ID is required but not provided")
        
        logger.info(f"Creating Hedra avatar with ID: {hedra_avatar_id}")
        try:
            hedra_avatar = hedra.AvatarSession(avatar_id=hedra_avatar_id)
            logger.info(f"Successfully created Hedra avatar session with ID: {hedra_avatar_id}")
        except Exception as e:
            logger.error(f"Failed to create avatar with ID {hedra_avatar_id}: {e}")
            import traceback
            logger.error(traceback.format_exc())
            raise Exception(f"Failed to create Hedra avatar with ID {hedra_avatar_id}: {e}")
        
        # Start the avatar
        logger.info("Starting Hedra avatar session...")
        await hedra_avatar.start(session, room=ctx.room)
        logger.info("Avatar started successfully")
        
        # Create agent with system prompt
        agent = Agent(instructions=system_prompt) if system_prompt else Agent()
        
        # Start the session with the agent
        logger.info(f"Starting agent session with room: {ctx.room.name}")
        logger.info(f"Room participants before session start: {len(ctx.room.remote_participants)}")
        
        # Don't close session when participant disconnects - let it finish speaking
        from livekit.agents import RoomInputOptions
        await session.start(
            agent=agent,
            room=ctx.room,
            room_input_options=RoomInputOptions(close_on_disconnect=False)
        )
        
        logger.info("Agent session started successfully")
        logger.info(f"Room participants after session start: {len(ctx.room.remote_participants)}")
        
        # Log participant events
        @ctx.room.on("participant_connected")
        def on_participant_connected(participant):
            logger.info(f"Participant connected: {participant.identity}")
        
        @ctx.room.on("track_subscribed")
        def on_track_subscribed(track, publication, participant):
            logger.info(f"Track subscribed: {track.kind} from {participant.identity}")
            if track.kind == "audio":
                logger.info("Audio track received from participant!")
        
        # Log session info (previously stored in Redis)
        logger.info(f"Hedra session active - Room: {ctx.room.name}, Session: {session_id}")
        
        # Wait for initial greeting from backend LLM
        logger.info("Waiting for initial greeting from backend LLM...")
        
        # Create a message queue and processing task
        message_queue = asyncio.Queue()
        
        # Task to process messages sequentially with minimal gaps
        async def process_message_queue():
            """Process messages from the queue with reduced gaps between sentences"""
            while True:
                try:
                    message = await message_queue.get()
                    if message is None:  # Shutdown signal
                        break
                    
                    logger.info(f"Speaking message: {message[:100]}...")
                    
                    # Speak the full message - session.say handles the queuing internally
                    # Allow interruptions so user can cut off the avatar mid-speech
                    await session.say(message, allow_interruptions=True)
                    
                    logger.info(f"Finished speaking message")
                except Exception as e:
                    logger.error(f"Error speaking message: {e}")
                    import traceback
                    logger.error(traceback.format_exc())
        
        # Start the queue processor
        queue_processor = asyncio.create_task(process_message_queue())
        
        # Add text message handler (like sharktank)
        def on_data_received(data: rtc.DataPacket):
            """Handle incoming text messages from backend"""
            try:
                if data.kind == rtc.DataPacketKind.KIND_RELIABLE:
                    message = data.data.decode('utf-8')
                    logger.info(f"Received text message from backend: {message}")
                    
                    # Add message to queue instead of speaking immediately
                    asyncio.create_task(message_queue.put(message))
                    logger.info(f"Added message to queue (queue size: {message_queue.qsize()})")
                    
            except Exception as e:
                logger.error(f"Error handling text message: {e}")
        
        # Register the synchronous callback
        ctx.room.on("data_received", on_data_received)
        
        logger.info("Hedra agent is now running and waiting for text messages...")
        
    except Exception as e:
        logger.error(f"[HEDRA ERROR] {type(e).__name__}: {e}")
        import traceback
        traceback.print_exc()


if __name__ == "__main__":
    cli.run_app(WorkerOptions(
        entrypoint_fnc=entrypoint,
        worker_type=WorkerType.ROOM,
        api_key=os.getenv("LIVEKIT_API_KEY"),
        api_secret=os.getenv("LIVEKIT_API_SECRET"),
        ws_url=os.getenv("LIVEKIT_URL", "ws://localhost:7880"),
    ))