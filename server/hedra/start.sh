#!/bin/bash

# Start Hedra Python Agent
echo "Starting Hedra LiveKit Agent..."

# Check if virtual environment exists
if [ ! -d "venv" ]; then
    echo "Creating virtual environment..."
    python3 -m venv venv
fi

# Activate virtual environment
source venv/bin/activate

# Install dependencies
echo "Installing dependencies..."
pip install -r requirements.txt

# Check for .env file
if [ ! -f ".env" ]; then
    echo "Creating .env file from example..."
    cp .env.example .env
    echo "Please edit .env file with your API keys before starting the agent."
    exit 1
fi

# Export environment variables
export $(cat .env | grep -v '^#' | xargs)

# Start the agent
echo "Starting agent..."
python agent.py