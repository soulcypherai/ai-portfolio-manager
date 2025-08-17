"""
Voice Handler - Manages voice configuration and cloning for Hedra avatars
"""

import os
from typing import Dict, Optional
import aiohttp
import structlog
from pydantic import BaseModel

logger = structlog.get_logger()


class VoiceConfig(BaseModel):
    """Voice configuration model"""
    voice_id: str
    name: str
    provider: str  # 'hedra' or 'elevenlabs'
    language: str = "en"
    settings: Optional[Dict] = None


class VoiceHandler:
    """Handles voice operations for Hedra avatars"""
    
    def __init__(self):
        self.hedra_api_key = os.getenv("HEDRA_API_KEY")
        self.elevenlabs_api_key = os.getenv("ELEVENLABS_API_KEY")
        self.base_url = "https://api.hedra.com/v1"
        self.elevenlabs_url = "https://api.elevenlabs.io/v1"
        self.session: Optional[aiohttp.ClientSession] = None
        self.default_voice_id = os.getenv("DEFAULT_HEDRA_VOICE_ID", "default")
        self.voice_cache: Dict[str, VoiceConfig] = {}
        
    async def initialize(self):
        """Initialize voice handler"""
        self.session = aiohttp.ClientSession()
        logger.info("Voice handler initialized")
        
    async def get_voice_config(self, voice_id: str) -> VoiceConfig:
        """Get voice configuration"""
        if voice_id in self.voice_cache:
            return self.voice_cache[voice_id]
            
        # Default voice configuration
        config = VoiceConfig(
            voice_id=voice_id,
            name="Default Voice",
            provider="hedra",
            language="en",
            settings={}
        )
        
        self.voice_cache[voice_id] = config
        return config
        
    async def clone_voice(self, audio_url: str, name: str) -> str:
        """Clone a voice using Hedra API"""
        headers = {
            "Authorization": f"Bearer {self.hedra_api_key}",
            "Content-Type": "application/json"
        }
        
        async with self.session.post(
            f"{self.base_url}/voices/clone",
            headers=headers,
            json={
                "audio_url": audio_url,
                "name": name,
                "description": f"Cloned voice: {name}"
            }
        ) as response:
            response.raise_for_status()
            data = await response.json()
            voice_id = data["voice_id"]
            
            logger.info("Cloned voice successfully", voice_id=voice_id, name=name)
            
            # Cache the voice config
            self.voice_cache[voice_id] = VoiceConfig(
                voice_id=voice_id,
                name=name,
                provider="hedra",
                language="en",
                settings={"cloned": True}
            )
            
            return voice_id
            
    async def list_voices(self) -> list[VoiceConfig]:
        """List available voices"""
        headers = {
            "Authorization": f"Bearer {self.hedra_api_key}",
        }
        
        voices = []
        
        # Get Hedra voices
        async with self.session.get(
            f"{self.base_url}/voices",
            headers=headers
        ) as response:
            if response.status == 200:
                data = await response.json()
                for voice in data.get("voices", []):
                    voices.append(VoiceConfig(
                        voice_id=voice["id"],
                        name=voice["name"],
                        provider="hedra",
                        language=voice.get("language", "en"),
                        settings=voice.get("settings", {})
                    ))
                    
        return voices
        
    async def get_elevenlabs_voices(self) -> list[VoiceConfig]:
        """Get available ElevenLabs voices"""
        if not self.elevenlabs_api_key:
            return []
            
        headers = {
            "xi-api-key": self.elevenlabs_api_key,
        }
        
        async with self.session.get(
            f"{self.elevenlabs_url}/voices",
            headers=headers
        ) as response:
            if response.status == 200:
                data = await response.json()
                return [
                    VoiceConfig(
                        voice_id=voice["voice_id"],
                        name=voice["name"],
                        provider="elevenlabs",
                        language="en",
                        settings=voice.get("settings", {})
                    )
                    for voice in data.get("voices", [])
                ]
        return []
        
    async def upload_voice_sample(self, file_path: str) -> str:
        """Upload voice sample and return URL"""
        headers = {
            "Authorization": f"Bearer {self.hedra_api_key}",
        }
        
        # Get presigned upload URL
        async with self.session.post(
            f"{self.base_url}/uploads/audio",
            headers=headers
        ) as response:
            response.raise_for_status()
            upload_data = await response.json()
            
        # Upload the file
        with open(file_path, "rb") as f:
            async with self.session.put(
                upload_data["upload_url"],
                data=f.read(),
                headers={"Content-Type": "audio/wav"}
            ) as response:
                response.raise_for_status()
                
        logger.info("Uploaded voice sample", url=upload_data["url"])
        return upload_data["url"]
        
    async def cleanup(self):
        """Cleanup resources"""
        if self.session:
            await self.session.close()