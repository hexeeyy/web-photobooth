import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Camera, SwitchCamera, Video, Sparkles, CheckCircle2, RotateCcw, Play, Square, Settings, Volume2, VolumeX, Eye, Wand2, Images } from 'lucide-react';
import { playCountdownBeep, playShutterSound, initAudio } from '../services/audio';
import { FILTERS, getFilterById } from '../constants/filters';
import { generateDemoShots } from '../services/demoShots';
import { LAYOUTS } from '../constants/layouts';
import CollageCanvas from './CollageCanvas';

const VIDEO_CLIP_DURATION_SECONDS = 5;

export default function CameraView({
  targetCount = 4,
  photoCount,
  onPhotoCountChange,
  layoutId = 'strip-4',
  onLayoutChange,
  selectedFilterId = 'normal',
  onFilterChange,
  onCaptureComplete,
  onCancel,
  onOpenGallery,
}) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const videoChunksRef = useRef([]);

  const [facingMode, setFacingMode] = useState('user'); // 'user' (selfie) or 'environment' (back)
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [videoDevices, setVideoDevices] = useState([]);
  const [zoomRange, setZoomRange] = useState(null);
  const [cameraZoom, setCameraZoom] = useState(null);
  const [cameraControlError, setCameraControlError] = useState('');
  const [hasPermission, setHasPermission] = useState(null);
  const [permissionError, setPermissionError] = useState('');
  
  const [isCapturingSequence, setIsCapturingSequence] = useState(false);
  const [currentShotIndex, setCurrentShotIndex] = useState(0);
  const [countdown, setCountdown] = useState(null);
  const [isRecordingClip, setIsRecordingClip] = useState(false);
  const [recordingProgress, setRecordingProgress] = useState(0);
  const [isFlashing, setIsFlashing] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);

  // Stored captured items for current sequence
  // Each item: { id, dataUrl, videoBlob, videoUrl, filterId }
  const [capturedShots, setCapturedShots] = useState([]);
  const [previewClipUrl, setPreviewClipUrl] = useState(null);
  const [layoutPreviewSize, setLayoutPreviewSize] = useState(null);
  const layoutPreviewRef = useRef(null);

  useEffect(() => {
    const preview = layoutPreviewRef.current;
    const layout = LAYOUTS.find((item) => item.id === layoutId);
    if (!preview || !layout) return undefined;

    const updateSize = () => {
      const ratio = layout.width / layout.height;
      const height = Math.min(preview.clientHeight, preview.clientWidth / ratio);
      setLayoutPreviewSize({ width: height * ratio, height });
    };

    const observer = new ResizeObserver(updateSize);
    observer.observe(preview);
    return () => observer.disconnect();
  }, [layoutId]);

  // Initialize Camera
  const startCamera = useCallback(async (facing, deviceId = '') => {
    try {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
      }

      const constraints = {
        video: {
          ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: facing } }),
          width: { ideal: 1920 },
          height: { ideal: 1080 },
          frameRate: { ideal: 30, max: 30 },
        },
        audio: false // audio not strictly required for photobooth clips and avoids mic permission block
      };

      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      streamRef.current = stream;
      const track = stream.getVideoTracks()[0];
      const actualFacingMode = track?.getSettings().facingMode;
      const zoomCapabilities = track?.getCapabilities?.().zoom;
      setZoomRange(zoomCapabilities ? { min: zoomCapabilities.min, max: zoomCapabilities.max } : null);
      setCameraZoom(track?.getSettings().zoom ?? null);
      if (actualFacingMode && actualFacingMode !== facing) setFacingMode(actualFacingMode);
      if (navigator.mediaDevices.enumerateDevices) {
        const devices = await navigator.mediaDevices.enumerateDevices();
        setVideoDevices(devices.filter((device) => device.kind === 'videoinput'));
      }

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.onloadedmetadata = () => {
          videoRef.current.play().catch(e => console.error("Video play error:", e));
        };
      }
      setHasPermission(true);
      setPermissionError('');
    } catch (err) {
      console.error('Camera access error:', err);
      setHasPermission(false);
      setPermissionError(err.message || 'Could not access camera. Please allow camera permissions.');
    }
  }, []);

  useEffect(() => {
    startCamera(facingMode, selectedDeviceId);
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
      }
    };
  }, [facingMode, selectedDeviceId, startCamera]);

  // Flip Camera
  const toggleFacingMode = () => {
    const nextFacing = facingMode === 'user' ? 'environment' : 'user';
    setSelectedDeviceId('');
    setFacingMode(nextFacing);
  };

  const handleSelectCamera = (event) => {
    setCameraControlError('');
    const deviceId = event.target.value;
    setSelectedDeviceId(deviceId);
    const selectedDevice = videoDevices.find((device) => device.deviceId === deviceId);
    const label = selectedDevice?.label.toLowerCase() || '';
    if (/front|user|selfie|facetime/.test(label)) setFacingMode('user');
    else if (deviceId) setFacingMode('environment');
  };

  const handleSetCameraZoom = async (zoom) => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    setCameraControlError('');
    try {
      await track.applyConstraints({ advanced: [{ zoom }] });
      setCameraZoom(track.getSettings().zoom ?? zoom);
    } catch (error) {
      console.error('Camera lens change failed:', error);
      setCameraControlError('This camera could not switch lenses.');
    }
  };

  // Helper to get supported mime type for MediaRecorder
  const getSupportedMimeType = () => {
    const types = [
      'video/mp4;codecs=avc1',
      'video/mp4',
      'video/webm;codecs=vp8',
      'video/webm;codecs=vp9',
      'video/webm',
    ];
    const playbackProbe = document.createElement('video');
    return types.find((type) =>
      MediaRecorder.isTypeSupported?.(type) && playbackProbe.canPlayType(type)
    ) || '';
  };

  // Capture Still Photo from Video with current Filter
  const captureStillPhoto = () => {
    if (!videoRef.current) return { dataUrl: null, rawDataUrl: null };
    const video = videoRef.current;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth || 1280;
    canvas.height = video.videoHeight || 720;
    const ctx = canvas.getContext('2d');

    // If front camera, mirror image
    if (facingMode === 'user') {
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
    }

    // 1. Raw untouched capture
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const rawDataUrl = canvas.toDataURL('image/jpeg', 0.95);

    // 2. Filtered capture
    const currentFilter = getFilterById(selectedFilterId);
    let filteredDataUrl = rawDataUrl;

    if (currentFilter && currentFilter.canvasFilter !== 'none') {
      try {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.filter = currentFilter.canvasFilter;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        ctx.filter = 'none';
        filteredDataUrl = canvas.toDataURL('image/jpeg', 0.95);
      } catch (e) {
        filteredDataUrl = rawDataUrl;
      }
    }

    return { dataUrl: filteredDataUrl, rawDataUrl };
  };

  // Trigger Single Shot Process (records a 5-second video clip and takes still photo)
  const recordShotProcess = (shotNum) => {
    return new Promise((resolve) => {
      const stream = streamRef.current;
      videoChunksRef.current = [];

      let recorder = null;
      const mimeType = getSupportedMimeType();
      if (stream && window.MediaRecorder && mimeType) {
        try {
          recorder = new MediaRecorder(stream, { mimeType });
          mediaRecorderRef.current = recorder;

          recorder.ondataavailable = (e) => {
            if (e.data && e.data.size > 0) {
              videoChunksRef.current.push(e.data);
            }
          };
          recorder.start(100);
          setIsRecordingClip(true);
        } catch (e) {
          console.warn('MediaRecorder init failed', e);
        }
      } else if (stream && window.MediaRecorder) {
        console.warn('No video format is supported for both recording and playback.');
      }

      // Record each shot for 5 seconds before taking its still photo.
      const totalSeconds = VIDEO_CLIP_DURATION_SECONDS;
      let remaining = totalSeconds;
      setCountdown(remaining);
      setRecordingProgress(0);

      const interval = setInterval(() => {
        remaining -= 1;
        setRecordingProgress(((totalSeconds - remaining) / totalSeconds) * 100);

        if (remaining > 0) {
          setCountdown(remaining);
          if (soundEnabled) playCountdownBeep(false);
        } else {
          // Finish recording
          clearInterval(interval);
          setCountdown(0);
          if (soundEnabled) playCountdownBeep(true);

          // Flash screen & shutter
          setIsFlashing(true);
          if (soundEnabled) playShutterSound();
          setTimeout(() => setIsFlashing(false), 350);

          // Snap Still Photo (both raw and filtered)
          const { dataUrl: photoDataUrl, rawDataUrl } = captureStillPhoto();

          // Stop Recorder
          if (recorder && recorder.state !== 'inactive') {
            recorder.onstop = () => {
              const videoBlob = new Blob(videoChunksRef.current, { type: recorder.mimeType || mimeType });
              const videoUrl = URL.createObjectURL(videoBlob);
              let videoUrlCopy = videoUrl;
              try {
                videoUrlCopy = URL.createObjectURL(videoBlob.slice(0));
              } catch (e) {}

              setIsRecordingClip(false);
              setCountdown(null);
              setRecordingProgress(0);

              resolve({
                id: `shot-${Date.now()}-${shotNum}`,
                dataUrl: photoDataUrl,
                rawDataUrl: rawDataUrl || photoDataUrl,
                videoBlob: videoBlob,
                videoUrl: videoUrl,
                videoUrlCopy: videoUrlCopy,
                videoDurationSeconds: VIDEO_CLIP_DURATION_SECONDS,
                filterId: selectedFilterId,
                timestamp: Date.now()
              });
            };
            recorder.stop();
          } else {
            setIsRecordingClip(false);
            setCountdown(null);
            setRecordingProgress(0);

            resolve({
              id: `shot-${Date.now()}-${shotNum}`,
              dataUrl: photoDataUrl,
              rawDataUrl: rawDataUrl || photoDataUrl,
              videoBlob: null,
              videoUrl: null,
              videoDurationSeconds: VIDEO_CLIP_DURATION_SECONDS,
              filterId: selectedFilterId,
              timestamp: Date.now()
            });
          }
        }
      }, 1000);
    });
  };

  // Start Sequence Capture (captures targetCount photos + 5s clips automatically)
  const startSequence = async () => {
    if (isCapturingSequence) return;
    initAudio();
    setIsCapturingSequence(true);
    const newShots = [];

    for (let i = 0; i < targetCount; i++) {
      setCurrentShotIndex(i + 1);

      // Short break between shots if not first
      if (i > 0) {
        setCountdown("Pose!");
        await new Promise((r) => setTimeout(r, 1800));
      }

      const shotResult = await recordShotProcess(i + 1);
      newShots.push(shotResult);
      setCapturedShots([...newShots]);
    }

    setIsCapturingSequence(false);
    setCurrentShotIndex(0);
    setCountdown(null);

    // Call complete callback with all captured shots
    if (onCaptureComplete) {
      onCaptureComplete(newShots);
    }
  };

  // Single shot manual capture
  const handleSingleManualShot = async () => {
    if (isCapturingSequence || isRecordingClip) return;
    initAudio();
    const nextIdx = capturedShots.length + 1;
    setCurrentShotIndex(nextIdx);

    const shotResult = await recordShotProcess(nextIdx);
    const updated = [...capturedShots, shotResult];
    setCapturedShots(updated);
    setCurrentShotIndex(0);

    if (updated.length >= targetCount) {
      if (onCaptureComplete) {
        onCaptureComplete(updated);
      }
    }
  };

  // Retake all shots
  const handleReset = () => {
    capturedShots.forEach(s => {
      if (s.videoUrl) URL.revokeObjectURL(s.videoUrl);
    });
    setCapturedShots([]);
    setCurrentShotIndex(0);
  };

  const handleLoadDemo = async () => {
    const demos = await generateDemoShots(targetCount);
    setCapturedShots(demos);
    if (onCaptureComplete) {
      onCaptureComplete(demos);
    }
  };

  const currentFilter = getFilterById(selectedFilterId);

  return (
    <div className="camera-view glass-theme relative w-full h-[100svh] h-[100dvh] min-h-[100svh] min-h-[100dvh] bg-black text-white flex flex-col overflow-x-hidden overflow-y-auto select-none">
      
      {/* Flash overlay */}
      {isFlashing && (
        <div className="absolute inset-0 bg-white z-50 pointer-events-none animate-flash" />
      )}

      {/* Top Header Bar */}
      <div className="relative z-20 shrink-0 flex items-center justify-between gap-1 px-2 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2 sm:gap-2 sm:px-4 sm:pb-3 bg-gradient-to-b from-black/80 via-black/40 to-transparent">
        <button
          onClick={onCancel}
          className="shrink-0 text-[10px] sm:text-xs uppercase tracking-wider font-semibold px-2 sm:px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/20 backdrop-blur-md transition-all active:scale-95"
        >
          Exit
        </button>

        {/* Shot Counter Pill */}
        <div className="min-w-0 flex-1 flex items-center justify-center gap-1 px-2 sm:px-3 py-1 rounded-full bg-white/15 backdrop-blur-md border border-white/10 text-[10px] sm:text-xs font-medium whitespace-nowrap">
          <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse"></span>
          <span>
            {capturedShots.length} / {targetCount} Shots
          </span>
          <span className="hidden sm:inline text-white/50 text-[10px] pl-1">• 5s Video Clips</span>
        </div>

        {/* Audio Toggle & Camera Flip */}
        <div className="shrink-0 flex items-center gap-1 sm:gap-2">
          <button
            onClick={onOpenGallery}
            className="p-1.5 sm:p-2 rounded-full bg-white/10 hover:bg-white/20 backdrop-blur-md active:scale-95"
            title="Gallery"
            aria-label="Gallery"
          >
            <Images size={17} />
          </button>
          <button
            onClick={handleLoadDemo}
            className="px-2 py-1 sm:px-2.5 rounded-full bg-rose-600/80 hover:bg-rose-500 backdrop-blur-md text-xs font-bold flex items-center gap-1 active:scale-95"
            title="Load Demo Photos & Clips"
          >
            <Wand2 size={13} />
            <span className="hidden sm:inline text-[10px]">Demo</span>
          </button>
          <button
            onClick={() => setSoundEnabled(!soundEnabled)}
            className="p-1.5 sm:p-2 rounded-full bg-white/10 hover:bg-white/20 backdrop-blur-md active:scale-95"
            title="Toggle Sound"
          >
            {soundEnabled ? <Volume2 size={17} /> : <VolumeX size={17} className="text-white/40" />}
          </button>
          {videoDevices.length > 1 && (
            <select
              aria-label="Select camera lens"
              value={selectedDeviceId}
              onChange={handleSelectCamera}
              className="max-w-28 rounded-full bg-white/10 px-2 py-1.5 text-[10px] text-white backdrop-blur-md"
            >
              <option value="" className="bg-zinc-900">
                Default {facingMode === 'user' ? 'Front' : 'Rear'} Camera
              </option>
              {videoDevices.map((device, index) => (
                <option key={device.deviceId} value={device.deviceId} className="bg-zinc-900">
                  {device.label || `Camera ${index + 1}`}
                </option>
              ))}
            </select>
          )}
          <button
            onClick={toggleFacingMode}
            className="p-1.5 sm:p-2 rounded-full bg-white/10 hover:bg-white/20 backdrop-blur-md active:scale-95"
            title="Flip Camera"
          >
            <SwitchCamera size={17} />
          </button>
        </div>
      </div>

      {/* Main Viewfinder */}
      <div className="camera-viewfinder relative flex-1 min-h-0 grid grid-cols-[minmax(0,1fr)_minmax(110px,32%)] sm:grid-cols-[minmax(0,1fr)_minmax(220px,30%)] gap-2 sm:gap-4 p-2 sm:p-4 overflow-hidden w-full">
        {zoomRange && zoomRange.min < 1 && zoomRange.max >= 1 && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-1 rounded-full bg-black/50 p-1 backdrop-blur-md">
            {[zoomRange.min, 1].map((zoom) => (
              <button
                key={zoom}
                type="button"
                onClick={() => handleSetCameraZoom(zoom)}
                aria-pressed={cameraZoom !== null && Math.abs(cameraZoom - zoom) < 0.01}
                className={`min-w-10 rounded-full px-2 py-1 text-[10px] font-semibold ${
                  cameraZoom !== null && Math.abs(cameraZoom - zoom) < 0.01
                    ? 'bg-white text-zinc-900'
                    : 'text-white/80'
                }`}
              >
                {zoom === 1 ? '1× Main' : `${zoom.toFixed(1)}×`}
              </button>
            ))}
          </div>
        )}
        {cameraControlError && (
          <p role="alert" className="absolute top-14 left-1/2 z-20 -translate-x-1/2 rounded-lg bg-black/75 px-3 py-2 text-center text-xs text-red-200">
            {cameraControlError}
          </p>
        )}
        <div className="relative min-w-0 min-h-0 flex items-center justify-center overflow-hidden rounded-xl bg-black/10">
          {permissionError ? (
            <div className="text-center p-4 max-w-sm bg-zinc-900/90 border border-white/10 rounded-2xl shadow-2xl">
              <p className="text-white/80 font-medium mb-4 text-xs">{permissionError}</p>
              <div className="flex flex-col gap-2">
                <button
                  onClick={() => startCamera(facingMode, selectedDeviceId)}
                  className="px-4 py-2 bg-rose-600 rounded-xl font-bold text-xs hover:bg-rose-500 active:scale-95 text-white"
                >
                  Retry Camera
                </button>
                <button
                  onClick={handleLoadDemo}
                  className="px-4 py-2 bg-white/15 hover:bg-white/25 rounded-xl font-bold text-xs active:scale-95 text-white flex items-center justify-center gap-1.5"
                >
                  <Wand2 size={14} />
                  Try Demo Photos & Clips
                </button>
              </div>
            </div>
          ) : (
          <div className="relative w-full h-full min-h-0 flex items-center justify-center">
            {/* Live Camera Stream */}
            <video
              ref={videoRef}
              playsInline
              autoPlay
              muted
              className={`w-full h-full min-h-0 min-w-0 object-contain transition-all duration-200 ${
                facingMode === 'user' ? 'scale-x-[-1]' : ''
              }`}
              style={{ filter: currentFilter.cssFilter }}
            />

            {/* Countdown / Recording HUD Overlay */}
            {countdown !== null && (
              <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none z-30">
                <div className="relative flex items-center justify-center">
                  {/* Circular Progress Ring */}
                  <div className="w-32 h-32 rounded-full border-4 border-white/20 flex items-center justify-center relative">
                    <div
                      className="absolute inset-0 rounded-full border-4 border-rose-500 transition-all duration-300"
                      style={{
                        clipPath: `polygon(50% 50%, -50% -50%, ${recordingProgress}% -50%, ${recordingProgress}% 150%, -50% 150%)`
                      }}
                    />
                    <span className="text-6xl font-black text-white drop-shadow-lg tracking-tighter animate-countdown">
                      {countdown}
                    </span>
                  </div>
                </div>

                <div className="mt-4 px-4 py-1.5 rounded-full bg-rose-600/90 backdrop-blur-md text-xs font-bold uppercase tracking-widest flex items-center gap-2 shadow-lg shadow-rose-900/40">
                  <span className="w-2.5 h-2.5 rounded-full bg-white animate-ping"></span>
                  Recording 5s Clip
                </div>
              </div>
            )}

            {/* In-Progress Shot Mini Indicator */}
            {isCapturingSequence && !countdown && (
              <div className="absolute top-4 left-1/2 -translate-x-1/2 px-4 py-1 rounded-full bg-black/60 backdrop-blur-md text-xs font-medium border border-white/10">
                Shot {currentShotIndex} of {targetCount}
              </div>
            )}

            {/* Filter Name Watermark Preview in Corner */}
            <div className="absolute bottom-3 left-3 px-2.5 py-1 rounded-md bg-black/40 backdrop-blur-md text-[11px] font-mono text-white/80 pointer-events-none">
              Filter: {currentFilter.name}
            </div>
          </div>
          )}
        </div>
        <aside className="min-w-0 min-h-0 flex flex-col items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/10 p-2 backdrop-blur-sm">
          <label className="w-full max-w-full text-center">
            <span className="sr-only">Frame layout</span>
            <select
              value={layoutId}
              onChange={(event) => onLayoutChange?.(event.target.value)}
              className="w-full max-w-full rounded-lg border border-white/20 bg-zinc-900/80 px-2 py-1.5 text-[10px] sm:text-xs text-white"
              aria-label="Frame layout"
            >
              {LAYOUTS.map((layout) => (
                <option key={layout.id} value={layout.id}>{layout.name}</option>
              ))}
            </select>
          </label>
          <div ref={layoutPreviewRef} className="camera-layout-preview flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden">
            <CollageCanvas
              layoutId={layoutId}
              photoCount={photoCount || targetCount}
              photos={capturedShots}
              selectedFilterId={selectedFilterId}
              previewMode
              previewSize={layoutPreviewSize}
            />
          </div>
          <span className="text-center text-[9px] sm:text-[10px] text-white/70">
            {capturedShots.length} / {targetCount} photos
          </span>
        </aside>
      </div>

      {/* Captured Thumbnails Tray */}
      {capturedShots.length > 0 && (
        <div className="relative z-20 px-4 py-2 bg-black/80 backdrop-blur-md flex items-center justify-between gap-3 border-t border-white/10">
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-1">
            {capturedShots.map((shot, idx) => (
              <div
                key={shot.id}
                className="relative group w-14 h-14 rounded-lg overflow-hidden border-2 border-rose-500/80 shrink-0 cursor-pointer shadow-md"
                onClick={() => setPreviewClipUrl(shot.videoUrl)}
              >
                <img src={shot.dataUrl} alt={`Shot ${idx + 1}`} className="w-full h-full object-cover" />
                <span className="absolute bottom-0 right-0 px-1 text-[9px] font-bold bg-black/70 text-white rounded-tl">
                  #{idx + 1}
                </span>
                {shot.videoUrl && (
                  <span className="absolute top-0.5 left-0.5 p-0.5 bg-rose-600 rounded text-[8px] leading-none">
                    ▶ {shot.videoDurationSeconds || 5}s
                  </span>
                )}
              </div>
            ))}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={handleReset}
              className="p-2 text-white/60 hover:text-white hover:bg-white/10 rounded-full text-xs flex items-center gap-1 active:scale-95"
              title="Retake All"
            >
              <RotateCcw size={16} />
              <span className="text-[11px]">Retake</span>
            </button>
            {capturedShots.length === targetCount && (
              <button
                onClick={() => onCaptureComplete(capturedShots)}
                className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 shadow-lg active:scale-95"
              >
                <CheckCircle2 size={16} />
                Done
              </button>
            )}
          </div>
        </div>
      )}

      {/* Filter Selector Carousel */}
      <div className="relative z-20 shrink-0 px-3 sm:px-4 py-2 bg-gradient-to-t from-black via-black/95 to-transparent">
        <div className="flex items-center justify-center mb-1.5">
          <label className="flex items-center gap-2 px-3 py-1 rounded-full bg-white/10 border border-white/10 text-[11px] text-white/80">
            <span>Photos</span>
            <select
              value={photoCount || targetCount}
              onChange={(e) => onPhotoCountChange?.(parseInt(e.target.value, 10))}
              disabled={isCapturingSequence || capturedShots.length > 0}
              className="bg-zinc-900 border border-white/20 rounded-md px-2 py-0.5 text-white text-xs disabled:opacity-50"
              aria-label="Number of photos"
            >
              {Array.from({ length: 12 }, (_, index) => index + 1).map((count) => (
                <option key={count} value={count}>{count}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
          {FILTERS.map((f) => {
            const isActive = selectedFilterId === f.id;
            return (
              <button
                key={f.id}
                onClick={() => onFilterChange(f.id)}
                className={`flex flex-col items-center gap-1 shrink-0 p-1.5 rounded-xl transition-all active:scale-95 ${
                  isActive
                    ? 'bg-white/20 border border-white/40 ring-1 ring-white/30'
                    : 'bg-white/5 hover:bg-white/10 border border-transparent opacity-70'
                }`}
              >
                <div
                  className="w-8 h-8 rounded-full border border-white/30 shadow-inner flex items-center justify-center text-[10px]"
                  style={{ backgroundColor: f.colorPreview }}
                >
                  {isActive && <Sparkles size={12} className="text-white drop-shadow" />}
                </div>
                <span className="text-[10px] font-medium whitespace-nowrap text-white/90">
                  {f.name}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Bottom Main Shutter Controls */}
      <div className="relative z-20 shrink-0 px-4 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6 sm:pb-6 bg-black flex items-center justify-around gap-4 border-t border-white/5">
        
        <div className="flex flex-col items-center gap-0.5 text-white/70">
          <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-white/10 border border-white/10">
            5s
          </span>
          <span className="text-[10px] text-white/50">Video</span>
        </div>

        {/* Big Shutter / Sequence Trigger Button */}
        <div className="relative flex items-center justify-center">
          <button
            onClick={startSequence}
            disabled={isCapturingSequence || isRecordingClip}
            className={`w-20 h-20 rounded-full border-4 border-white flex items-center justify-center p-1.5 shadow-2xl transition-all active:scale-90 ${
              isCapturingSequence || isRecordingClip
                ? 'opacity-60 scale-95'
                : 'hover:scale-105 hover:border-rose-400'
            }`}
          >
            <div className="w-full h-full rounded-full bg-rose-500 hover:bg-rose-400 transition-colors flex flex-col items-center justify-center shadow-inner">
              <Camera size={26} className="text-white" />
              <span className="text-[8px] font-bold uppercase tracking-wider text-white/90 mt-0.5">
                {targetCount} Shots
              </span>
            </div>
          </button>
        </div>

        {/* Single Shot Trigger button */}
        <button
          onClick={handleSingleManualShot}
          disabled={isCapturingSequence || isRecordingClip || capturedShots.length >= targetCount}
          className="flex flex-col items-center gap-0.5 text-white/70 hover:text-white disabled:opacity-30 active:scale-95"
        >
          <span className="p-2 rounded-full bg-white/10 border border-white/10">
            <Camera size={16} />
          </span>
          <span className="text-[10px] text-white/50">1 Shot</span>
        </button>
      </div>

      {/* Video Clip Modal Preview */}
      {previewClipUrl && (
        <div className="fixed inset-0 z-50 bg-black/90 backdrop-blur-md flex flex-col items-center justify-center p-4">
          <div className="relative max-w-sm w-full bg-zinc-900 rounded-3xl overflow-hidden border border-white/20 shadow-2xl">
            <div className="p-3 bg-zinc-800 flex items-center justify-between border-b border-white/10">
              <span className="text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 text-rose-400">
                <Video size={14} /> Motion Video Clip
              </span>
              <button
                onClick={() => setPreviewClipUrl(null)}
                className="text-xs px-2.5 py-1 bg-white/10 hover:bg-white/20 rounded-full"
              >
                Close
              </button>
            </div>
            <video
              src={previewClipUrl}
              autoPlay
              loop
              playsInline
              controls
              className="w-full h-auto aspect-[3/4] object-cover bg-black"
            />
          </div>
        </div>
      )}

    </div>
  );
}
