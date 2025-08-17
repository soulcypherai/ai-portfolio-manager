"""
Cost Tracker - Monitors and tracks Hedra usage costs
"""

import time
from typing import Dict, Optional
import redis.asyncio as redis
import structlog
from dataclasses import dataclass, asdict
import json

logger = structlog.get_logger()

# Hedra pricing: $0.05 per minute
HEDRA_COST_PER_MINUTE = 0.05


@dataclass
class SessionCost:
    """Session cost tracking data"""
    session_id: str
    user_id: str
    avatar_id: str
    start_time: float
    end_time: Optional[float] = None
    duration_seconds: float = 0.0
    cost: float = 0.0
    status: str = "active"  # active, completed, terminated


class CostTracker:
    """Tracks costs for Hedra avatar sessions"""
    
    def __init__(self):
        self.redis_client: Optional[redis.Redis] = None
        self.active_sessions: Dict[str, SessionCost] = {}
        
    async def initialize(self, redis_client: redis.Redis):
        """Initialize cost tracker with Redis client"""
        self.redis_client = redis_client
        logger.info("Cost tracker initialized")
        
    async def start_session(self, session_id: str, user_id: str, avatar_id: str):
        """Start tracking cost for a session"""
        session = SessionCost(
            session_id=session_id,
            user_id=user_id,
            avatar_id=avatar_id,
            start_time=time.time()
        )
        
        self.active_sessions[session_id] = session
        
        # Store in Redis for persistence
        await self._save_session_to_redis(session)
        
        # Publish session start event
        await self.redis_client.publish(
            "hedra:session:started",
            json.dumps({
                "session_id": session_id,
                "user_id": user_id,
                "avatar_id": avatar_id,
                "timestamp": session.start_time
            })
        )
        
        logger.info(
            "Started cost tracking",
            session_id=session_id,
            user_id=user_id,
            avatar_id=avatar_id
        )
        
    async def stop_session(self, session_id: str):
        """Stop tracking cost for a session"""
        if session_id not in self.active_sessions:
            logger.warning("Session not found for cost tracking", session_id=session_id)
            return
            
        session = self.active_sessions[session_id]
        session.end_time = time.time()
        session.duration_seconds = session.end_time - session.start_time
        session.cost = self._calculate_cost(session.duration_seconds)
        session.status = "completed"
        
        # Save final session data
        await self._save_session_to_redis(session)
        
        # Update user's total cost
        await self._update_user_total_cost(session.user_id, session.cost)
        
        # Publish session end event
        await self.redis_client.publish(
            "hedra:session:ended",
            json.dumps({
                "session_id": session_id,
                "duration_seconds": session.duration_seconds,
                "cost": session.cost,
                "timestamp": session.end_time
            })
        )
        
        # Remove from active sessions
        del self.active_sessions[session_id]
        
        logger.info(
            "Stopped cost tracking",
            session_id=session_id,
            duration_seconds=session.duration_seconds,
            cost=session.cost
        )
        
    async def get_session_cost(self, session_id: str) -> float:
        """Get current cost for an active session"""
        if session_id in self.active_sessions:
            session = self.active_sessions[session_id]
            current_duration = time.time() - session.start_time
            return self._calculate_cost(current_duration)
            
        # Try to get from Redis
        session_data = await self.redis_client.get(f"session:cost:{session_id}")
        if session_data:
            session = SessionCost(**json.loads(session_data))
            if session.status == "active":
                current_duration = time.time() - session.start_time
                return self._calculate_cost(current_duration)
            return session.cost
            
        return 0.0
        
    async def get_user_total_cost(self, user_id: str, period: str = "month") -> float:
        """Get total cost for a user in a given period"""
        key = f"user:cost:{user_id}:{period}"
        total = await self.redis_client.get(key)
        return float(total) if total else 0.0
        
    async def terminate_session(self, session_id: str, reason: str = "limit_reached"):
        """Forcefully terminate a session"""
        if session_id in self.active_sessions:
            session = self.active_sessions[session_id]
            session.status = "terminated"
            await self.stop_session(session_id)
            
            # Publish termination event
            await self.redis_client.publish(
                "hedra:session:terminated",
                json.dumps({
                    "session_id": session_id,
                    "reason": reason,
                    "timestamp": time.time()
                })
            )
            
    def _calculate_cost(self, duration_seconds: float) -> float:
        """Calculate cost based on duration"""
        duration_minutes = duration_seconds / 60.0
        return round(duration_minutes * HEDRA_COST_PER_MINUTE, 4)
        
    async def _save_session_to_redis(self, session: SessionCost):
        """Save session data to Redis"""
        key = f"session:cost:{session.session_id}"
        await self.redis_client.set(
            key,
            json.dumps(asdict(session)),
            ex=86400  # Expire after 24 hours
        )
        
    async def _update_user_total_cost(self, user_id: str, cost: float):
        """Update user's total cost"""
        # Update monthly total
        month_key = f"user:cost:{user_id}:month"
        await self.redis_client.incrbyfloat(month_key, cost)
        
        # Set expiry to end of month
        await self.redis_client.expire(month_key, 2592000)  # 30 days
        
        # Update daily total
        day_key = f"user:cost:{user_id}:day"
        await self.redis_client.incrbyfloat(day_key, cost)
        await self.redis_client.expire(day_key, 86400)  # 24 hours
        
    async def get_active_sessions(self) -> Dict[str, SessionCost]:
        """Get all active sessions"""
        return self.active_sessions.copy()
        
    async def get_session_stats(self, session_id: str) -> Optional[Dict]:
        """Get detailed stats for a session"""
        if session_id in self.active_sessions:
            session = self.active_sessions[session_id]
            current_duration = time.time() - session.start_time
            return {
                **asdict(session),
                "current_duration": current_duration,
                "current_cost": self._calculate_cost(current_duration)
            }
            
        # Try Redis
        session_data = await self.redis_client.get(f"session:cost:{session_id}")
        if session_data:
            return json.loads(session_data)
            
        return None