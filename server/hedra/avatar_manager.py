"""
Avatar Manager - Handles Hedra avatar creation and management
"""

import os
from typing import Dict, Optional
from dataclasses import dataclass
import aiohttp
import structlog
from pydantic import BaseModel

logger = structlog.get_logger()


@dataclass
class AvatarConfig:
    """Avatar configuration data"""
    avatar_id: str
    hedra_avatar_id: str
    name: str
    voice_id: Optional[str] = None
    system_prompt: Optional[str] = None
    settings: Optional[Dict] = None


class HedraAvatarResponse(BaseModel):
    """Hedra API avatar response"""
    id: str
    name: str
    image_url: str
    video_url: Optional[str] = None
    status: str
    created_at: str


class AvatarManager:
    """Manages Hedra avatar operations"""
    
    def __init__(self):
        self.api_key = os.getenv("HEDRA_API_KEY")
        self.base_url = "https://api.hedra.com/v1"
        self.session: Optional[aiohttp.ClientSession] = None
        self.avatar_cache: Dict[str, AvatarConfig] = {}
        
    async def initialize(self):
        """Initialize the avatar manager"""
        self.session = aiohttp.ClientSession(
            headers={
                "Authorization": f"Bearer {self.api_key}",
                "Content-Type": "application/json"
            }
        )
        logger.info("Avatar manager initialized")
        
    async def get_avatar_config(self, avatar_id: str) -> AvatarConfig:
        """Get avatar configuration from cache or API"""
        # Check cache first
        if avatar_id in self.avatar_cache:
            return self.avatar_cache[avatar_id]
            
        # Fetch from database (mocked for now)
        # In production, this would query your database
        config = AvatarConfig(
            avatar_id=avatar_id,
            hedra_avatar_id=avatar_id,  # This would be the actual Hedra avatar ID
            name=f"Avatar {avatar_id}",
            voice_id=None,  # Use default voice
            system_prompt="You are a helpful AI assistant.",
            settings={}
        )
        
        # Cache the configuration
        self.avatar_cache[avatar_id] = config
        return config
        
    async def create_avatar(self, image_url: str, name: str) -> HedraAvatarResponse:
        """Create a new Hedra avatar"""
        async with self.session.post(
            f"{self.base_url}/avatars",
            json={
                "image_url": image_url,
                "name": name
            }
        ) as response:
            response.raise_for_status()
            data = await response.json()
            logger.info("Created Hedra avatar", avatar_id=data["id"], name=name)
            return HedraAvatarResponse(**data)
            
    async def get_avatar(self, hedra_avatar_id: str) -> HedraAvatarResponse:
        """Get Hedra avatar details"""
        async with self.session.get(
            f"{self.base_url}/avatars/{hedra_avatar_id}"
        ) as response:
            response.raise_for_status()
            data = await response.json()
            return HedraAvatarResponse(**data)
            
    async def list_avatars(self) -> list[HedraAvatarResponse]:
        """List all Hedra avatars"""
        async with self.session.get(f"{self.base_url}/avatars") as response:
            response.raise_for_status()
            data = await response.json()
            return [HedraAvatarResponse(**avatar) for avatar in data["avatars"]]
            
    async def upload_image(self, file_path: str) -> str:
        """Upload image to Hedra and return URL"""
        # Get presigned upload URL
        async with self.session.post(
            f"{self.base_url}/uploads/image"
        ) as response:
            response.raise_for_status()
            upload_data = await response.json()
            
        # Upload the file
        with open(file_path, "rb") as f:
            async with self.session.put(
                upload_data["upload_url"],
                data=f.read(),
                headers={"Content-Type": "image/jpeg"}
            ) as response:
                response.raise_for_status()
                
        logger.info("Uploaded image to Hedra", url=upload_data["url"])
        return upload_data["url"]
        
    async def cleanup(self):
        """Cleanup resources"""
        if self.session:
            await self.session.close()