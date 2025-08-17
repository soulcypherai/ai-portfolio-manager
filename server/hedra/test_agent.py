#!/usr/bin/env python3
"""
Simple test to verify Hedra agent components
"""

import os
import asyncio
from dotenv import load_dotenv

load_dotenv()

async def test_imports():
    print("Testing imports...")
    try:
        from livekit.agents import Agent, AgentSession, JobContext, WorkerOptions, WorkerType, cli
        print("✓ LiveKit agents imported")
        
        from livekit.plugins import hedra, openai
        print("✓ Plugins imported")
        
        from PIL import Image
        print("✓ PIL imported")
        
        # Test OpenAI realtime
        print("\nTesting OpenAI Realtime Model...")
        realtime_model = openai.realtime.RealtimeModel(voice="ash")
        print(f"✓ RealtimeModel created: {realtime_model}")
        
        # Test environment variables
        print("\nChecking environment variables...")
        print(f"LIVEKIT_URL: {os.getenv('LIVEKIT_URL', 'Not set')}")
        print(f"LIVEKIT_API_KEY: {os.getenv('LIVEKIT_API_KEY', 'Not set')}")
        print(f"HEDRA_API_KEY: {'Set' if os.getenv('HEDRA_API_KEY') else 'Not set'}")
        print(f"OPENAI_API_KEY: {'Set' if os.getenv('OPENAI_API_KEY') else 'Not set'}")
        
        # Test image
        print("\nChecking avatar image...")
        image_path = "/app/jonathan-king.png"
        if os.path.exists(image_path):
            print(f"✓ Image found at {image_path}")
        else:
            print(f"✗ Image not found at {image_path}")
            # Check current directory
            if os.path.exists("jonathan-king.png"):
                print("✓ Image found in current directory")
        
        print("\nAll imports successful!")
        
    except Exception as e:
        print(f"Error: {e}")
        import traceback
        traceback.print_exc()

if __name__ == "__main__":
    asyncio.run(test_imports())