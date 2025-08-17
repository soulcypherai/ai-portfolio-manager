import { useState, useEffect, useRef } from 'react';
import * as Tone from 'tone';
import { GestureMusicHandle } from './GestureMusic';
import { useAnalytics } from '@/hooks/useAnalytics';
import { useParams } from 'react-router-dom';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useSelector } from 'react-redux';
import { RootState } from '@/store';

interface MusicDeckProps {
  gestureMusicRef: React.RefObject<GestureMusicHandle>;
  isVisible: boolean;
  isRemixing: boolean;
  onRemixStart: () => void;
  onRemixEnd: () => void;
  isGestureMode: boolean;
  onGestureModeToggle: (enabled: boolean) => void;
}

const MusicDeck: React.FC<MusicDeckProps> = ({ gestureMusicRef, isVisible, isRemixing, onRemixStart, onRemixEnd, isGestureMode, onGestureModeToggle }) => {
  const { slug } = useParams();
  const personas = useSelector((state:RootState) => state.app.personas);
  const currentPersona = personas.find((p) => p.slug === slug);
  const avatarId = currentPersona?.id || "default";
  const { track } = useAnalytics();
  
  const [isExpanded, setIsExpanded] = useState(false);
  const [bpm, setBpm] = useState(120);
  const [currentBar, setCurrentBar] = useState(0);
  const [isRemixEnabled, setIsRemixEnabled] = useState(false);
  const [initialExpanded, setInitialExpanded] = useState(false);
  const [canRestart, setCanRestart] = useState(false);
  const intervalRef = useRef<NodeJS.Timeout | undefined>(undefined);

  // Update BPM and bar count from Tone.js Transport
  useEffect(() => {
    if (!isVisible) return;

    const updateTransportData = () => {
      setBpm(Tone.Transport.bpm.value);
      // Calculate progress from seconds (assuming 4/4 time and 120 BPM by default)
      const secondsElapsed = Tone.Transport.seconds;
      const beatsPerSecond = Tone.Transport.bpm.value / 60;
      const beatsElapsed = secondsElapsed * beatsPerSecond;
      const barsElapsed = beatsElapsed / 4; // 4 beats per bar
      const bar = Math.floor(barsElapsed);
      setCurrentBar(bar);
      
      // Enable remix after 8 bars (16 seconds at 120 BPM)
      setIsRemixEnabled(secondsElapsed >= 16);
    };

    // Update every 100ms for smooth animation
    intervalRef.current = setInterval(updateTransportData, 100);

    return () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
      }
    };
  }, [isVisible]);

  // Auto-expand when first shown
  useEffect(() => {
    if (isVisible && !initialExpanded) {
      setIsExpanded(true);
      setInitialExpanded(true);
      track('music_deck_opened', { avatar_id: avatarId, auto_expanded: true });
    }
  }, [isVisible, initialExpanded, track, avatarId]);

  // Removed unused drag handling functions

  const handleRemixClick = async () => {
    if (!isRemixEnabled || isRemixing || !isGestureMode) return;

    // Track click
    track('remix_click', {
      avatar_id: avatarId,
      current_bar: currentBar,
      bpm: bpm,
      recording_duration: Tone.Transport.seconds
    });

    // Notify parent
    onRemixStart();

    try {
      await gestureMusicRef.current?.stopAndRemix();
    } finally {
      onRemixEnd();
      // Enable restart button after remix completes
      setCanRestart(true);
      console.log('[MusicDeck] Remix completed, user can restart manually');
    }
  };

  const handleGestureModeToggle = () => {
    const newMode = !isGestureMode;
    onGestureModeToggle(newMode);
    
    // Reset restart state when toggling
    setCanRestart(false);
    
    track('gesture_mode_toggle', {
      avatar_id: avatarId,
      enabled: newMode
    });
  };

  const handleRestartGestureMusic = () => {
    console.log('[MusicDeck] User clicked restart gesture music');
    
    // Reset transport first to ensure 16-bar restriction applies
    gestureMusicRef.current?.resetTransport();
    
    // Then restart music systems
    gestureMusicRef.current?.restartMusic();
    setCanRestart(false);
    
    track('gesture_music_restart', {
      avatar_id: avatarId
    });
  };

  // Removed unused handleGrabHandleClick function

  if (!isVisible) return null;

  return (
    <div 
      className={`absolute bottom-24 right-4 z-40 transition-transform duration-300 ease-out ${
        isExpanded ? 'translate-y-0' : 'translate-y-full'
      }`}
    >

      {/* Main panel - Gesture mode toggle and Remix button */}
      <div className="h-12 flex items-center justify-center gap-2">
        {/* Gesture Mode Toggle */}
        <Tooltip open={undefined}>
          <TooltipTrigger asChild>
            <button
              onClick={handleGestureModeToggle}
              className={`px-3 py-1.5 rounded-full font-medium text-xs transition-colors flex items-center gap-1 ${
                isGestureMode
                  ? 'bg-green-500 text-white hover:bg-green-600 active:scale-95'
                  : 'bg-gray-600 text-gray-300 hover:bg-gray-500 active:scale-95'
              }`}
            >
              <span>👋 {isGestureMode ? 'ON' : 'OFF'}</span>
            </button>
          </TooltipTrigger>
          <TooltipContent>
            <p>{isGestureMode ? 'Disable gesture controls' : 'Enable gesture controls'}</p>
          </TooltipContent>
        </Tooltip>

        {/* Remix Button - only show if gesture mode is on */}
        {isGestureMode && (
          <Tooltip open={undefined}>
            <TooltipTrigger asChild>
              <button
                onClick={handleRemixClick}
                disabled={!isRemixEnabled || isRemixing}
                className={`px-3 py-1.5 rounded-full font-medium text-xs transition-colors flex items-center gap-1 ${
                  isRemixEnabled && !isRemixing
                    ? 'bg-accent text-black hover:bg-accent/90 active:scale-95'
                    : 'bg-gray-600 text-gray-400 cursor-not-allowed'
                }`}
              >
                {isRemixing && (
                  <svg className="animate-spin h-3 w-3 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4l3-3-3-3v4a8 8 0 000 16v-4l-3 3 3 3v-4a8 8 0 01-8-8z"></path>
                  </svg>
                )}
                <span>🎛 Remix</span>
              </button>
            </TooltipTrigger>
            {!isRemixEnabled && (
              <TooltipContent>
                <p>Enabled after 16 bars of music</p>
              </TooltipContent>
            )}
          </Tooltip>
        )}

        {/* Restart Button - show after remix completes */}
        {isGestureMode && canRestart && (
          <Tooltip open={undefined}>
            <TooltipTrigger asChild>
              <button
                onClick={handleRestartGestureMusic}
                className="px-3 py-1.5 rounded-full font-medium text-xs transition-colors flex items-center gap-1 bg-blue-500 text-white hover:bg-blue-600 active:scale-95"
              >
                <span>🔄 Restart</span>
              </button>
            </TooltipTrigger>
            <TooltipContent>
              <p>Start new gesture music session</p>
            </TooltipContent>
          </Tooltip>
        )}
      </div>
    </div>
  );
};

export default MusicDeck;