#!/bin/bash

# Activate virtual environment
cd /Users/abhinav/soulcypher/pitchroom/server/hedra
source venv/bin/activate

# Set debug logging
export HEDRA_LOG_LEVEL=DEBUG
export LIVEKIT_LOG_LEVEL=DEBUG
export PYTHONUNBUFFERED=1

# Run the agent with output to both console and log file
python agent.py start 2>&1 | tee agent.log