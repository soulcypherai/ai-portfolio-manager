import { useEffect, useRef, useState, useImperativeHandle, forwardRef } from 'react';
import { LocalVideoTrack } from 'livekit-client';
import { HandLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import * as THREE from 'three';
import * as Tone from 'tone';
import { useParams } from 'react-router-dom';
import { gestureMusicService } from '@/services/GestureMusicService';
import { useAuth } from '@/contexts/AuthContext';
import { useAnalytics } from '@/hooks/useAnalytics';
import { useSelector } from 'react-redux';
import { RootState } from '@/store';
import { Persona } from '@/types/slices';

interface GestureMusicProps {
  videoTrack: LocalVideoTrack;
  onRemixReady?: (result: { audioUrl: string; visemes: any }) => void;
}

export interface GestureMusicHandle {
  stopAndRemix: () => Promise<void>;
  restartMusic: () => void;
  resetTransport: () => void;
}

interface HandLandmarks {
  x: number;
  y: number;
  z: number;
}

// Music Manager Class - Ported from reference implementation
class MusicManager {
  private polySynth: Tone.PolySynth;
  private arpeggios: Map<number, Tone.Pattern<string>>;
  private synthPresets: any[];
  private currentSynthIndex: number;
  private reverb: Tone.Reverb;
  private delay: Tone.FeedbackDelay;
  private analyser: Tone.Analyser;
  private handVolumes: Map<number, number>;

  constructor() {
    this.arpeggios = new Map();
    this.currentSynthIndex = 0;
    
    // FM Synthesis presets
    this.synthPresets = [
      { harmonicity: 4, modulationIndex: 3, oscillator: { type: 'sine' } },
      { harmonicity: 1, modulationIndex: 8, oscillator: { type: 'sawtooth' } },
      { harmonicity: 2, modulationIndex: 12, oscillator: { type: 'sine' } }
    ];

    // --- Create FX chain similar to reference implementation ---
    this.reverb = new Tone.Reverb({ decay: 5, preDelay: 0, wet: 0.8 }).toDestination();
    this.delay = new Tone.FeedbackDelay("8n", 0.5).connect(this.reverb);
    this.analyser = new Tone.Analyser("waveform", 1024);

    // Track per-hand velocity so we can pass it to each note trigger
    this.handVolumes = new Map();

    this.polySynth = new Tone.PolySynth(
      Tone.FMSynth,
      {
        ...this.synthPresets[0],
        envelope: {
          attack: 0.01,
          decay: 0.1,
          sustain: 0.5,
          release: 0.4
        }
      }
    );

    // Audio routing: synth → analyser → delay → reverb → destination
    this.polySynth.connect(this.analyser);
    this.analyser.connect(this.delay);
  }

  startArpeggio(handIndex: number, note: string) {
    // Dispose any existing pattern for this hand
    if (this.arpeggios.has(handIndex)) {
      const old = this.arpeggios.get(handIndex);
      if (old) {
        old.stop();
        old.dispose();
      }
    }

    // Build 6-note chord (minor pentatonic root)
    const chord = Tone.Frequency(note).harmonize([0, 3, 5, 7, 10, 12])
      .map(f => Tone.Frequency(f).toNote());

    const pattern = new Tone.Pattern<string>((time, currentNote) => {
      const velocity = this.handVolumes.get(handIndex) ?? 0.3;
      this.polySynth.triggerAttackRelease(currentNote as string, '16n', time, velocity);
    }, chord as string[], 'upDown');

    pattern.interval = '16n';
    pattern.start();
    this.arpeggios.set(handIndex, pattern);
  }

  updateArpeggio(handIndex: number, note: string) {
    const arpeggio = this.arpeggios.get(handIndex);
    if (arpeggio) {
      arpeggio.values = [note, note, note, note];
    }
  }

  updateArpeggioVolume(_handIndex: number, velocity: number) {
    // Clamp & store per-hand velocity
    const v = Math.max(0, Math.min(1, velocity));
    this.handVolumes.set(_handIndex, v);
    this.polySynth.volume.value = Tone.gainToDb(v);
  }

  stopArpeggio(handIndex: number) {
    const arpeggio = this.arpeggios.get(handIndex);
    if (arpeggio) {
      arpeggio.stop();
      arpeggio.dispose(); // Properly dispose to prevent memory leak
      this.arpeggios.delete(handIndex);
    }
  }

  // NEW: Stop all music playback
  stopAllMusic() {
    // Stop all arpeggios
    this.arpeggios.forEach((arpeggio) => {
      arpeggio.stop();
      arpeggio.dispose();
    });
    this.arpeggios.clear();
    
    // Stop all notes on the synth
    this.polySynth.releaseAll();
    
    // Reset volume
    this.polySynth.volume.value = 0;
  }

  cycleSynth() {
    // Stop arpeggios while switching
    this.arpeggios.forEach((pat) => {
      pat.stop();
      pat.dispose();
    });
    this.arpeggios.clear();

    this.currentSynthIndex = (this.currentSynthIndex + 1) % this.synthPresets.length;
    const preset = this.synthPresets[this.currentSynthIndex];

    // Rebuild synth totally so envelope / oscillator changes apply
    this.polySynth.dispose();
    this.polySynth = new Tone.PolySynth(Tone.FMSynth, preset);
    this.polySynth.connect(this.analyser);

    // Apply per-preset FX wet values if provided
    this.reverb.wet.value = preset.effects?.reverbWet ?? 0.8;
    this.delay.wet.value  = preset.effects?.delayWet  ?? 0;
  }

  connectToRecorder(recorder: Tone.Recorder) {
    this.polySynth.connect(recorder);
  }

  dispose() {
    this.arpeggios.forEach(arpeggio => arpeggio.dispose());
    this.polySynth.dispose();
    if (this.reverb) this.reverb.dispose();
    if (this.delay) this.delay.dispose();
    if (this.analyser) this.analyser.dispose();
  }
}

// Drum Manager Class - Ported from reference implementation
class DrumManager {
  private players: Tone.Players;
  private drumSequencer: Tone.Sequence;
  private currentPattern: { [key: string]: boolean[] };
  private fingerToDrumMap: { [key: string]: string };
  private activeDrums: Set<string>;

  constructor() {
    this.activeDrums = new Set();
    this.fingerToDrumMap = {
      'index': 'kick',
      'middle': 'snare',
      'ring': 'hihat',
      'pinky': 'clap'
    };

    // High-quality samples from reference project (tiny wavs)
    this.players = new Tone.Players({
      kick: 'https://raw.githubusercontent.com/collidingScopes/arpeggiator/main/assets/kick.wav',
      snare: 'https://raw.githubusercontent.com/collidingScopes/arpeggiator/main/assets/snare.wav',
      hihat: 'https://raw.githubusercontent.com/collidingScopes/arpeggiator/main/assets/hihat.wav',
      clap: 'https://raw.githubusercontent.com/collidingScopes/arpeggiator/main/assets/clap.wav'
    }, () => {
      console.log('[DrumManager] samples loaded');
    }).toDestination();

    // 16-step drum pattern (syncopated)
    this.currentPattern = {
      kick: [true, false, false, false, false, true, false, false, true, false, false, true, false, true, false, false],
      snare: [false, false, false, false, true, false, false, false, false, false, false, false, true, false, false, false],
      hihat: [false, true, false, true, false, true, false, true, false, true, false, true, false, true, false, true],
      clap: [false, false, false, false, true, false, false, true, false, false, false, false, true, false, false, false]
    };

    this.drumSequencer = this.initializeDrumSequencer();
  }

  private initializeDrumSequencer() {
    return new Tone.Sequence((time, step) => {
      Object.keys(this.currentPattern).forEach(drumType => {
        if (this.currentPattern[drumType][step] && this.activeDrums.has(drumType)) {
          this.playDrumSound(drumType, time);
        }
      });
    }, Array.from({ length: 16 }, (_, i) => i), '16n');
  }

  private playDrumSound(drumType: string, time: number) {
    this.players.player(drumType).start(time);
  }

  updateActiveDrums(fingerStates: { [key: string]: boolean }) {
    Object.keys(fingerStates).forEach(finger => {
      const drumType = this.fingerToDrumMap[finger];
      if (drumType) {
        if (fingerStates[finger]) {
          this.activeDrums.add(drumType);
        } else {
          this.activeDrums.delete(drumType);
        }
      }
    });
  }

  start() {
    // Ensure sequencer is properly disposed and recreated
    if (this.drumSequencer) {
      this.drumSequencer.dispose();
    }
    this.drumSequencer = this.initializeDrumSequencer();
    this.drumSequencer.start();
    console.log('[DrumManager] Sequencer started');
  }

  stop() {
    if (this.drumSequencer) {
      this.drumSequencer.stop();
      console.log('[DrumManager] Sequencer stopped');
    }
  }

  // NEW: Stop all drum playback
  stopAllDrums() {
    if (this.drumSequencer) {
      this.drumSequencer.stop();
      this.drumSequencer.dispose();
      console.log('[DrumManager] All drums stopped and sequencer disposed');
    }
    this.activeDrums.clear();
  }

  // NEW: Reset drum manager state
  reset() {
    console.log('[DrumManager] Resetting drum manager state');
    this.stopAllDrums();
    this.activeDrums.clear();
    // Recreate sequencer
    this.drumSequencer = this.initializeDrumSequencer();
  }

  connectToRecorder(recorder: Tone.Recorder) {
    this.players.connect(recorder);
  }

  dispose() {
    if (this.drumSequencer) {
      this.drumSequencer.dispose();
    }
    if (this.players) this.players.dispose();
  }
}

const GestureMusic = forwardRef<GestureMusicHandle, GestureMusicProps>(
  ({ videoTrack, onRemixReady }, ref) => {
    const { slug } = useParams();
    const personas = useSelector((state:RootState) => state.app.personas);
    const currentPersona = personas.find((p:Persona) => p.slug === slug);
    const avatarId = currentPersona?.id || "default";
    const { getToken } = useAuth();
    const { track, trackFeatureUsage, trackError } = useAnalytics();
    // Generate session ID for this gesture music session
    const sessionId = `gesture-${avatarId}-${Date.now()}`;
    
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const videoElementRef = useRef<HTMLVideoElement>(null);
    const handLandmarkerRef = useRef<HandLandmarker | null>(null);
    const musicManagerRef = useRef<MusicManager | null>(null);
    const drumManagerRef = useRef<DrumManager | null>(null);
    const recorderRef = useRef<Tone.Recorder | null>(null);
    const chunksRef = useRef<Blob[]>([]);
    const sceneRef = useRef<THREE.Scene | null>(null);
    const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
    const animationFrameRef = useRef<number | undefined>(undefined);
    const detectTimeoutRef = useRef<number | undefined>(undefined);
    
    // Track previous values to prevent unnecessary updates
    const prevNoteRef = useRef<string>('');
    const prevVelocityRef = useRef<number>(0);
    const isArpeggioActiveRef = useRef<boolean>(false);
    
    // Static scale array to avoid creating new array every frame
    const scaleNotes = useRef(['C3', 'Eb3', 'F3', 'G3', 'Bb3', 'C4', 'Eb4', 'F4', 'G4', 'Bb4', 'C5', 'Eb5']);
    
    const [isInitialized, setIsInitialized] = useState(false);
    const [isRecording, setIsRecording] = useState(false);
    const isRecordingRef = useRef(false);
    const [isRemixing, setIsRemixing] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const flushHandleRef = useRef<number | undefined>(undefined);

    const frameIntervalRef = useRef<number>(33); // adaptive detection/render interval

    // Helper to start recording only when we really need it (first gesture)
    const startRecordingIfNeeded = () => {
      if (!isRecordingRef.current && recorderRef.current) {
        recorderRef.current.start();
        setIsRecording(true);
        isRecordingRef.current = true;
        // start periodic flush to prevent unbounded memory usage
        flushHandleRef.current = window.setInterval(async () => {
          if (recorderRef.current && isRecordingRef.current) {
            try {
              const blob = await recorderRef.current.stop();
              console.info('[GM DEBUG] Flush chunk size', blob.size);
              chunksRef.current.push(blob);
              // restart immediately
              await recorderRef.current.start();
              // DEBUG: verify recorder has input and context is running
              console.info('[GM DEBUG] Recorder started', {
                inputs: recorderRef.current.numberOfInputs,
                contextState: Tone.getContext().state
              });
              // Ensure master bus is connected each time we (re)start recording
              Tone.getDestination().connect(recorderRef.current);
            } catch (e) {
              console.error('[GM] flush error', e);
            }
          }
        }, 10000); // every 10s
      }
    };

    // Expose methods to parent component
    useImperativeHandle(ref, () => ({
      stopAndRemix: async () => {
        if (recorderRef.current && isRecording) {
          try {
            track('gesture_music_remix_started', {
              avatar_id: avatarId,
              session_id: sessionId,
              recording_duration: Tone.getTransport().seconds
            });
            
            // STOP ALL MUSIC PLAYBACK FIRST
            console.log('[GM] Stopping all music playback for remix...');
            setIsRemixing(true);
            musicManagerRef.current?.stopAllMusic();
            drumManagerRef.current?.stopAllDrums();
            
            // Stop gesture detection to prevent new music from starting
            if (detectTimeoutRef.current) {
              clearTimeout(detectTimeoutRef.current);
              detectTimeoutRef.current = undefined;
            }
            
            const blob = await recorderRef.current.stop();
            console.info('[GM DEBUG] Final chunk size', blob.size);
            // add last chunk and clear interval
            if (flushHandleRef.current) {
              clearInterval(flushHandleRef.current);
            }
            chunksRef.current.push(blob);
            const finalBlob = new Blob(chunksRef.current, { type: blob.type || 'audio/webm' });
            chunksRef.current = [] as any;
            setIsRecording(false);
            isRecordingRef.current = false;
            
            // Call the remix API with sessionId
            const result = await gestureMusicService.completeRemix(finalBlob, avatarId, sessionId);
            
            track('gesture_music_remix_completed', {
              avatar_id: avatarId,
              session_id: sessionId,
              blob_size: finalBlob.size
            });
            
            // Don't automatically restart - let user decide
            console.log('[GM] Remix completed, waiting for user to restart');
            onRemixReady?.(result);
          } catch (error) {
            console.error('[GM] Error stopping recording:', error);
            trackError(error as Error, {
              context: 'gesture_music_remix',
              avatar_id: avatarId,
              session_id: sessionId
            });
            setError('Failed to stop recording');
          } finally {
            // Always reset remixing state
            console.log('[GM] Resetting remixing state to false in finally block');
            setIsRemixing(false);
          }
        }
      },
      restartMusic: () => {
        console.log('[GM] Restarting music systems...');
        
        // Force reset remixing state
        setIsRemixing(false);
        console.log('[GM] Remixing state reset to false in restartMusic');
        
        // Double-check the state after a brief delay
        setTimeout(() => {
          console.log('[GM] Remixing state check after restart:', isRemixing);
        }, 100);
        
        // Reset Tone.js transport to 0 and restart
        try {
          console.log('[GM] Audio context state before restart:', Tone.getContext().state);
          Tone.getTransport().stop();
          Tone.getTransport().position = 0;
          Tone.getTransport().start();
          console.log('[GM] Transport reset to 0 and restarted');
          console.log('[GM] Audio context state after restart:', Tone.getContext().state);
        } catch (e) {
          console.log('[GM] Transport restart error:', e);
        }
        
        // Reset drum manager state and restart
        console.log('[GM] Resetting drum manager...');
        drumManagerRef.current?.reset();
        console.log('[GM] Starting drum manager...');
        drumManagerRef.current?.start();
        
        // Reset arpeggio state
        isArpeggioActiveRef.current = false;
        prevNoteRef.current = '';
        prevVelocityRef.current = 0;
        
        // Reset recording state
        setIsRecording(false);
        isRecordingRef.current = false;
        chunksRef.current = [];
        
        // Clear any existing flush interval
        if (flushHandleRef.current) {
          clearInterval(flushHandleRef.current);
          flushHandleRef.current = undefined;
        }
        
        // Ensure recorder is properly connected after restart
        if (recorderRef.current && musicManagerRef.current && drumManagerRef.current) {
          musicManagerRef.current.connectToRecorder(recorderRef.current);
          drumManagerRef.current.connectToRecorder(recorderRef.current);
          console.log('[GM] Recorder connections re-established');
        }
        
        // Restart gesture detection loop
        if (isInitialized && videoElementRef.current) {
          console.log('[GM] Restarting gesture detection...');
          console.log('[GM] Video element ready state:', videoElementRef.current.readyState);
          console.log('[GM] Hand landmarker available:', !!handLandmarkerRef.current);
          
          // Clear any existing timeout
          if (detectTimeoutRef.current) {
            clearTimeout(detectTimeoutRef.current);
            detectTimeoutRef.current = undefined;
          }
          
          // Restart detection loop with full logic
          let lastDetectTime = 0;
          let detectionCount = 0;
          let totalDetectionTime = 0;
          
          const detectGestures = () => {
            const now = performance.now();
            if (now - lastDetectTime < frameIntervalRef.current) {
              setTimeout(detectGestures, frameIntervalRef.current);
              return;
            }
            lastDetectTime = now;
            
            const videoElement = videoElementRef.current;
            if (videoElement && handLandmarkerRef.current) {
              const t0 = performance.now();
              
              let result;
              try {
                result = handLandmarkerRef.current.detectForVideo(videoElement, performance.now());
              } catch (e) {
                console.error('[GM] detectForVideo error', e);
                result = { landmarks: [] } as any;
              }
              
              const detectionTime = performance.now() - t0;

              // Track performance metrics every 100 detections
              detectionCount++;
              totalDetectionTime += detectionTime;

              if (detectionCount % 100 === 0) {
                const avgDetectionTime = totalDetectionTime / 100;
                
                // adapt frame interval (simple 2-step: 30fps → 15fps)
                if (avgDetectionTime > 40 && frameIntervalRef.current === 33) {
                  frameIntervalRef.current = 66;
                } else if (avgDetectionTime < 25 && frameIntervalRef.current === 66) {
                  frameIntervalRef.current = 33;
                }

                // reset for next measurement window
                totalDetectionTime = 0;
              }
              
              // Process hand landmarks
              if (result.landmarks && result.landmarks.length > 0) {
                processHandLandmarks(result.landmarks);
              }
            }
            
            // Continue detection loop
            detectTimeoutRef.current = window.setTimeout(detectGestures, frameIntervalRef.current);
          };
          
          // Start the detection loop
          detectGestures();
        }
      },
      resetTransport: () => {
        console.log('[GM] Resetting transport to 0');
        try {
          Tone.getTransport().stop();
          Tone.getTransport().position = 0;
          console.log('[GM] Transport reset to 0');
        } catch (e) {
          console.log('[GM] Transport reset error:', e);
        }
      }
    }));

    // Initialize MediaPipe and music systems
    useEffect(() => {
      const initializeGestureMusic = async () => {
        try {
          trackFeatureUsage('gesture_music_init', {
            avatar_id: avatarId,
            session_id: sessionId
          });
          
          // Set up auth token for gesture music service
          gestureMusicService.setTokenGetter(() => {
            return getToken();
          });
          
          // Try to start AudioContext
          await Tone.start();
          if (Tone.getContext().state !== 'running') {
            const resumeCtx = async () => {
              await Tone.start();
              if (Tone.getContext().state === 'running') {
                window.removeEventListener('click', resumeCtx);
              }
            };
            window.addEventListener('click', resumeCtx);
          }
          
          // Debug – confirm AudioContext is running
          
          track('gesture_music_audio_context', {
            state: Tone.getContext().state,
            avatar_id: avatarId,
            session_id: sessionId
          });
          
          // Initialize MediaPipe
          const vision = await FilesetResolver.forVisionTasks(
            'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm'
          );
          
          const handLandmarker = await HandLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
              delegate: 'GPU'
            },
            numHands: 2,
            runningMode: 'VIDEO'
          });
          
          handLandmarkerRef.current = handLandmarker;
          
          // Initialize music systems
          musicManagerRef.current = new MusicManager();
          drumManagerRef.current = new DrumManager();
          
          // Initialize recorder
          if (Tone.Recorder.supported) {
            recorderRef.current = new Tone.Recorder();
            if (recorderRef.current) {
              musicManagerRef.current.connectToRecorder(recorderRef.current);
              drumManagerRef.current.connectToRecorder(recorderRef.current);
              // Tap master output so any future Tone nodes are captured
              Tone.getDestination().connect(recorderRef.current);
            }
          } else {
            // MediaRecorder API not supported – using stub implementation
            recorderRef.current = {
              start: async () => { /* no-op */ },
              stop: async () => { 
                return new Blob([], { type: 'audio/webm' });
              },
              dispose: () => {}
            } as any;
          }
          
          // Initialize Three.js scene
          initializeThreeScene();
          
          setIsInitialized(true);
          
          track('gesture_music_initialized', {
            avatar_id: avatarId,
            session_id: sessionId,
            success: true
          });
          
        } catch (error) {
          console.error('[GM] Initialization error:', error);
          trackError(error as Error, {
            context: 'gesture_music_init',
            avatar_id: avatarId,
            session_id: sessionId
          });
          setError('Failed to initialize gesture music system');
        }
      };

      initializeGestureMusic();

      return () => {
        // Cleanup
        if (animationFrameRef.current) {
          cancelAnimationFrame(animationFrameRef.current);
        }
        if (detectTimeoutRef.current) {
          clearTimeout(detectTimeoutRef.current);
        }
        // Stop Tone transport and dispose safely
        try {
          Tone.getTransport().stop();
        } catch {}
        musicManagerRef.current?.dispose();
        drumManagerRef.current?.dispose();
        recorderRef.current?.dispose();
        handLandmarkerRef.current?.close();
        rendererRef.current?.dispose();
      };
    }, []);

    // Initialize Three.js scene with gesture music visualizations
    const initializeThreeScene = () => {
      if (!canvasRef.current) {
        console.error('[GM] Canvas ref not available for Three.js');
        return;
      }

      const scene = new THREE.Scene();
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 1000);
      const renderer = new THREE.WebGLRenderer({ canvas: canvasRef.current, alpha: true });
      
      const canvasWidth = canvasRef.current.clientWidth || 640;
      const canvasHeight = canvasRef.current.clientHeight || 480;
      
      renderer.setSize(canvasWidth, canvasHeight);
      // Cap device pixel ratio for performance
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
      renderer.setClearColor(0x000000, 0);
      
      camera.position.z = 1;
      
      sceneRef.current = scene;
      rendererRef.current = renderer;
      
      // Create beat indicator grid (16 steps, 4x4 layout)
      const beatIndicators: THREE.Mesh[] = [];
      for (let i = 0; i < 16; i++) {
        const x = (i % 4) * 0.4 - 0.6; // 4 columns
        const y = Math.floor(i / 4) * 0.3 - 0.45; // 4 rows
        
        const geometry = new THREE.CircleGeometry(0.05, 8);
        const material = new THREE.MeshBasicMaterial({ 
          color: 0x333333, 
          transparent: true, 
          opacity: 0.3 
        });
        const indicator = new THREE.Mesh(geometry, material);
        indicator.position.set(x, y, 0);
        scene.add(indicator);
        beatIndicators.push(indicator);
      }
      
      
      // Create hand position indicators
      const leftHandGeometry = new THREE.RingGeometry(0.08, 0.12, 8);
      const leftHandMaterial = new THREE.MeshBasicMaterial({ 
        color: 0xff6b6b, 
        transparent: true, 
        opacity: 0.7 
      });
      const leftHandIndicator = new THREE.Mesh(leftHandGeometry, leftHandMaterial);
      leftHandIndicator.visible = false;
      scene.add(leftHandIndicator);
      
      const rightHandGeometry = new THREE.RingGeometry(0.08, 0.12, 8);
      const rightHandMaterial = new THREE.MeshBasicMaterial({ 
        color: 0x4ecdc4, 
        transparent: true, 
        opacity: 0.7 
      });
      const rightHandIndicator = new THREE.Mesh(rightHandGeometry, rightHandMaterial);
      rightHandIndicator.visible = false;
      scene.add(rightHandIndicator);
      
      // Store references for animation updates
      const visualElements = {
        beatIndicators,
        leftHandIndicator,
        rightHandIndicator
      };
      
      // Start render loop with music visualization
      let currentBeat = 0;
      let lastRenderTime = 0;
      const animate = (now: number) => {
        animationFrameRef.current = requestAnimationFrame(animate as FrameRequestCallback);
        // Throttle render to match detection interval (approx fps)
        if (now - lastRenderTime < frameIntervalRef.current) return;
        lastRenderTime = now;
        
        // Update beat indicators based on Tone.js transport
        if (Tone.getTransport().state === 'started') {
          const progress = Tone.getTransport().progress;
          const newBeat = Math.floor(progress * 16) % 16;
          
          // Reset previous beat indicator
          if (beatIndicators[currentBeat]) {
            const material = beatIndicators[currentBeat].material as THREE.MeshBasicMaterial;
            material.color.setHex(0x333333);
            material.opacity = 0.3;
          }
          
          // Highlight current beat
          if (beatIndicators[newBeat]) {
            const material = beatIndicators[newBeat].material as THREE.MeshBasicMaterial;
            material.color.setHex(0x00ff88);
            material.opacity = 0.9;
          }
          
          currentBeat = newBeat;
        }
        
        
        renderer.render(scene, camera);
      };
      
      animationFrameRef.current = requestAnimationFrame(animate as FrameRequestCallback);
      
      // Store elements for external updates
      (scene as any).visualElements = visualElements;
    };

    // Start gesture tracking when initialized
    useEffect(() => {
      if (!isInitialized || !videoTrack) return;

      const startTracking = async () => {
        try {
          // Begin gesture tracking for this video track
          
          // Attach video track to video element
          const videoElement = videoElementRef.current;
          if (!videoElement) return;
          
          videoTrack.attach(videoElement);
          
          // Wait until the video element has dimensions & is playable
          if (videoElement.readyState < 2) {
            await new Promise<void>((resolve) => {
              const handler = () => {
                if (videoElement.readyState >= 2) {
                  videoElement.removeEventListener('loadedmetadata', handler);
                  resolve();
                }
              };
              videoElement.addEventListener('loadedmetadata', handler);
              // Fallback timeout in case event never fires
              setTimeout(() => resolve(), 2000);
            });
          }

          // Ensure the element is actually playing (Safari/iOS needs this)
          try {
            await videoElement.play();
          } catch {
            /* ignore autoplay block */
          }
          
          // Start music systems
          Tone.getTransport().start();
          if (drumManagerRef.current) {
            drumManagerRef.current.start();
            console.log('[GM] Drum sequencer started during initial tracking');
          }
          
          // Start gesture detection loop
          let lastDetectTime = 0;
          let detectionCount = 0;
          let totalDetectionTime = 0;
          
          const detectGestures = () => {
            const now = performance.now();
            if (now - lastDetectTime < frameIntervalRef.current) {
              setTimeout(detectGestures, frameIntervalRef.current);
              return;
            }
            lastDetectTime = now;
            
            if (videoElement && handLandmarkerRef.current) {
              const t0 = performance.now();
              
              let result;
              try {
                result = handLandmarkerRef.current.detectForVideo(videoElement, performance.now());
              } catch (e) {
                console.error('[GM] detectForVideo error', e);
                result = { landmarks: [] } as any;
              }
              
              const detectionTime = performance.now() - t0;

              // Track performance metrics every 100 detections
              detectionCount++;
              totalDetectionTime += detectionTime;

              if (detectionCount % 100 === 0) {
                const avgDetectionTime = totalDetectionTime / 100;
                
                // adapt frame interval (simple 2-step: 30fps → 15fps)
                if (avgDetectionTime > 40 && frameIntervalRef.current === 33) {
                  frameIntervalRef.current = 66;
                } else if (avgDetectionTime < 25 && frameIntervalRef.current === 66) {
                  frameIntervalRef.current = 33;
                }

                // reset for next measurement window
                totalDetectionTime = 0;
              }
              
              // Process hand landmarks
              if (result.landmarks && result.landmarks.length > 0) {
                processHandLandmarks(result.landmarks);
              }
            }
            
            // Continue detection loop
            detectTimeoutRef.current = window.setTimeout(detectGestures, frameIntervalRef.current);
          };
          
          detectGestures();
          
        } catch (error) {
          console.error('[GM] Error starting tracking:', error);
          setError('Failed to start gesture tracking');
        }
      };

      startTracking();
    }, [isInitialized, videoTrack]);

    // Process hand landmarks for music control
    const processHandLandmarks = (landmarks: HandLandmarks[][]) => {
      const scene = sceneRef.current;
      const visualElements = (scene as any)?.visualElements;
      
      landmarks.forEach((handLandmarks, handIndex) => {
        if (handIndex === 0) {
          // Left hand - arpeggio control
          processArpeggioControl(handLandmarks);
          
          // Update left hand visualization
          if (visualElements?.leftHandIndicator) {
            const palm = handLandmarks[9]; // Middle finger MCP joint
            // Convert normalized coordinates to Three.js coordinates (-1 to 1)
            // Flip X coordinate to match mirrored video
            const x = -((palm.x * 2) - 1); // Convert 0-1 to -1 to 1, then flip
            const y = -((palm.y * 2) - 1); // Convert 0-1 to 1 to -1 (flipped Y)
            
            visualElements.leftHandIndicator.position.set(x, y, 0);
            visualElements.leftHandIndicator.visible = true;
          }
        } else if (handIndex === 1) {
          // Right hand - drum control
          processDrumControl(handLandmarks);
          
          // Update right hand visualization
          if (visualElements?.rightHandIndicator) {
            const palm = handLandmarks[9]; // Middle finger MCP joint
            // Convert normalized coordinates to Three.js coordinates (-1 to 1)
            // Flip X coordinate to match mirrored video
            const x = -((palm.x * 2) - 1); // Convert 0-1 to -1 to 1, then flip
            const y = -((palm.y * 2) - 1); // Convert 0-1 to 1 to -1 (flipped Y)
            
            visualElements.rightHandIndicator.position.set(x, y, 0);
            visualElements.rightHandIndicator.visible = true;
          }
        }
      });
      
      // Hide hand indicators when no hands detected
      if (landmarks.length === 0 && visualElements) {
        if (visualElements.leftHandIndicator) {
          visualElements.leftHandIndicator.visible = false;
        }
        if (visualElements.rightHandIndicator) {
          visualElements.rightHandIndicator.visible = false;
        }
      } else if (landmarks.length === 1 && visualElements) {
        // Only one hand detected, hide the other indicator
        if (visualElements.leftHandIndicator && landmarks.length < 1) {
          visualElements.leftHandIndicator.visible = false;
        }
        if (visualElements.rightHandIndicator && landmarks.length < 2) {
          visualElements.rightHandIndicator.visible = false;
        }
      }
    };

    const processArpeggioControl = (landmarks: HandLandmarks[]) => {
      // Don't process gestures during remix
      if (isRemixing) {
        console.log('[GM] Skipping arpeggio control - remixing state:', isRemixing);
        return;
      }
      
      // Debug: log when arpeggio processing is active (only occasionally)
      if (Math.random() < 0.01) { // 1% chance to log
        console.log('[GM] Processing arpeggio control, remixing state:', isRemixing);
      }
      
      const handTip = landmarks[9]; // Middle finger MCP joint
      const thumbTip = landmarks[4];
      const indexTip = landmarks[8];
      
      // Map Y position to scale
      const normY = Math.max(0, Math.min(1, 1 - handTip.y));
      const noteIndex = Math.floor(normY * 12);
      const note = scaleNotes.current[Math.max(0, Math.min(scaleNotes.current.length - 1, noteIndex))];
      
      // Calculate volume from thumb-index distance
      const distance = Math.sqrt(
        Math.pow(thumbTip.x - indexTip.x, 2) + 
        Math.pow(thumbTip.y - indexTip.y, 2)
      );
      const velocity = Math.max(0, Math.min(1.0, distance * 15)); // boosted factor
      
      // Only update if values actually changed
      const shouldBeActive = velocity > 0.05;
      const noteChanged = note !== prevNoteRef.current;
      const velocityChanged = Math.abs(velocity - prevVelocityRef.current) > 0.02;
      const activeStateChanged = shouldBeActive !== isArpeggioActiveRef.current;
      
      if (musicManagerRef.current && (noteChanged || velocityChanged || activeStateChanged)) {
        console.log('[GM] Processing arpeggio:', { note, velocity, shouldBeActive });
        // Ensure recorder running once we generate audible content
        startRecordingIfNeeded();
        if (shouldBeActive) {
          if (!isArpeggioActiveRef.current || noteChanged) {
            // Only start new arpeggio if note changed or wasn't active
            musicManagerRef.current.startArpeggio(0, note);
            isArpeggioActiveRef.current = true;
          } else {
            // Just update existing arpeggio
            musicManagerRef.current.updateArpeggio(0, note);
          }
          musicManagerRef.current.updateArpeggioVolume(0, velocity);
        } else {
          musicManagerRef.current.stopArpeggio(0);
          isArpeggioActiveRef.current = false;
        }
        
        prevNoteRef.current = note;
        prevVelocityRef.current = velocity;
      }
      
      // Check for fist (synth cycling)
      const isFist = checkIsFist(landmarks);
      if (isFist) {
        musicManagerRef.current?.cycleSynth();
      }
    };

    const processDrumControl = (landmarks: HandLandmarks[]) => {
      // Don't process gestures during remix
      if (isRemixing) {
        console.log('[GM] Skipping drum control - remixing state:', isRemixing);
        return;
      }
      
      // Debug: log when drum processing is active (only occasionally)
      if (Math.random() < 0.01) { // 1% chance to log
        console.log('[GM] Processing drum control, remixing state:', isRemixing);
      }
      
      // Detect finger states
      const fingerStates = {
        index: landmarks[8].y < landmarks[6].y,
        middle: landmarks[12].y < landmarks[10].y,
        ring: landmarks[16].y < landmarks[14].y,
        pinky: landmarks[20].y < landmarks[18].y
      };
      
      // Debug: log active drums periodically
      const activeDrums = Object.entries(fingerStates)
        .filter(([_, isActive]) => isActive)
        .map(([finger, _]) => finger);
      
      if (activeDrums.length > 0) {
        console.log('[GM] Active drums:', activeDrums);
      }
      
      drumManagerRef.current?.updateActiveDrums(fingerStates);
      
      // If any drum becomes active, ensure recording has started
      if (Object.values(fingerStates).some(Boolean)) {
        startRecordingIfNeeded();
      }
    };

    const checkIsFist = (landmarks: HandLandmarks[]): boolean => {
      const palmCenter = landmarks[9];
      const fingertips = [landmarks[8], landmarks[12], landmarks[16], landmarks[20]];
      
      return fingertips.every(tip => {
        const distance = Math.sqrt(
          Math.pow(tip.x - palmCenter.x, 2) + 
          Math.pow(tip.y - palmCenter.y, 2)
        );
        return distance < 0.1;
      });
    };

    if (error) {
      return (
        <div className="absolute inset-0 flex items-center justify-center bg-red-500/20 text-red-300">
          {error}
        </div>
      );
    }

    return (
      <div className="absolute inset-0 z-10 pointer-events-none overflow-hidden">
        {/* Hidden video element for MediaPipe */}
        <video
          ref={videoElementRef}
          width={640}
          height={480}
          className="absolute -left-[9999px] top-0 w-[640px] h-[480px] opacity-0"
          style={{ transform: 'scaleX(-1)' }}
          autoPlay
          playsInline
          muted
        />
        
        {/* Three.js visualization canvas */}
        <canvas
          ref={canvasRef}
          className="absolute inset-0 w-full h-full pointer-events-none z-10"
          style={{ 
            backgroundColor: 'transparent'
          }}
        />
        
        {/* Status indicator */}
        {isInitialized && isRecording && (
          <div className="absolute top-4 left-4 bg-red-500 text-white px-2 py-1 rounded text-sm z-20">
            Recording
          </div>
        )}
        
      </div>
    );
  }
);

GestureMusic.displayName = 'GestureMusic';

export default GestureMusic;