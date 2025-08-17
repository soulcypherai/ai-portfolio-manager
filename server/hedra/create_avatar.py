#!/usr/bin/env python3
"""
Create a Hedra avatar using the jonathan-king.png image
"""

import os
import json
import asyncio
import aiohttp
from pathlib import Path
from dotenv import load_dotenv

load_dotenv()

HEDRA_API_KEY = os.getenv("HEDRA_API_KEY")
HEDRA_API_URL = "https://api.hedra.com"


async def create_hedra_avatar():
    """Create a new Hedra avatar from jonathan-king.png"""
    
    if not HEDRA_API_KEY:
        print("ERROR: HEDRA_API_KEY not found in environment")
        return None
    
    async with aiohttp.ClientSession() as session:
        try:
            # Step 1: Create a new avatar/portrait
            print("Creating new Hedra avatar...")
            
            headers = {
                "X-API-Key": HEDRA_API_KEY,
                "Content-Type": "application/json"
            }
            
            # Create portrait/avatar
            async with session.post(
                f"{HEDRA_API_URL}/v1/portrait",
                headers=headers,
                json={"aspect_ratio": "1:1"}
            ) as response:
                if response.status != 200:
                    error_text = await response.text()
                    raise Exception(f"Failed to create avatar: {response.status} - {error_text}")
                
                avatar_data = await response.json()
                print(f"Avatar created with ID: {avatar_data.get('id')}")
                
            # Step 2: Upload the image
            print("Uploading jonathan-king.png...")
            
            # Read the image file
            image_path = Path(__file__).parent.parent.parent / "jonathan-king.png"
            if not image_path.exists():
                raise Exception(f"Image not found: {image_path}")
                
            with open(image_path, "rb") as f:
                image_data = f.read()
            
            # Upload to the provided URL
            upload_url = avatar_data.get("uploadUrl") or avatar_data.get("upload_url")
            if not upload_url:
                raise Exception("No upload URL in response")
            
            async with session.put(
                upload_url,
                data=image_data,
                headers={"Content-Type": "image/png"}
            ) as response:
                if response.status not in (200, 204):
                    error_text = await response.text()
                    raise Exception(f"Failed to upload image: {response.status} - {error_text}")
            
            print("Image uploaded successfully!")
            
            # Save avatar info
            avatar_info = {
                "id": avatar_data.get("id"),
                "name": "Jonathan King",
                "created_at": avatar_data.get("created_at"),
                "full_response": avatar_data
            }
            
            # Save to file
            output_path = Path(__file__).parent / "jonathan-king-avatar.json"
            with open(output_path, "w") as f:
                json.dump(avatar_info, f, indent=2)
            
            print("\n=== Hedra Avatar Created Successfully ===")
            print(f"Avatar ID: {avatar_data.get('id')}")
            print(f"Info saved to: {output_path}")
            print("=========================================\n")
            
            return avatar_data.get("id")
            
        except Exception as e:
            print(f"ERROR: {e}")
            raise


if __name__ == "__main__":
    avatar_id = asyncio.run(create_hedra_avatar())
    if avatar_id:
        print(f"\nNext steps:")
        print(f"1. Update HEDRA_AVATAR_ID in .env to: {avatar_id}")
        print(f"2. Update database with this avatar ID")
        print(f"3. Restart the Hedra agent to use the new avatar")