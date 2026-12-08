import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Bot, Sparkles } from 'lucide-react';
import {
  LAUNCHER_SIZE,
  LAUNCHER_MARGIN,
  LAUNCHER_STORAGE_KEY,
  clampLauncherPosition,
  getDefaultLauncherPosition,
  type LauncherPosition,
} from './aiKnowledge';

interface AiLauncherProps {
  onOpen: () => void;
  hasUnread: boolean;
  isMinimized?: boolean;
  buttonRef?: React.RefObject<HTMLButtonElement | null>;
}

const DRAG_THRESHOLD_PX = 6;

function loadStoredPosition(): LauncherPosition | null {
  try {
    const raw = sessionStorage.getItem(LAUNCHER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LauncherPosition>;
    if (typeof parsed.x === 'number' && typeof parsed.y === 'number' && Number.isFinite(parsed.x) && Number.isFinite(parsed.y)) {
      return { x: parsed.x, y: parsed.y };
    }
  } catch {
    // Ignore storage errors
  }
  return null;
}

function savePosition(pos: LauncherPosition): void {
  try {
    sessionStorage.setItem(LAUNCHER_STORAGE_KEY, JSON.stringify(pos));
  } catch {
    // Ignore storage errors
  }
}

export const AiLauncher: React.FC<AiLauncherProps> = ({
  onOpen,
  hasUnread,
  isMinimized = false,
  buttonRef,
}) => {
  const [position, setPosition] = useState<LauncherPosition>(() => {
    if (typeof window === 'undefined') return { x: 24, y: 24 };
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const stored = loadStoredPosition();
    return stored
      ? clampLauncherPosition(stored, viewport, LAUNCHER_SIZE, LAUNCHER_MARGIN)
      : getDefaultLauncherPosition(viewport, LAUNCHER_SIZE, LAUNCHER_MARGIN);
  });

  const [isDragging, setIsDragging] = useState(false);

  const dragStateRef = useRef<{
    active: boolean;
    pointerId: number | null;
    startClientX: number;
    startClientY: number;
    startPosX: number;
    startPosY: number;
    moved: boolean;
  }>({
    active: false,
    pointerId: null,
    startClientX: 0,
    startClientY: 0,
    startPosX: 0,
    startPosY: 0,
    moved: false,
  });

  const suppressNextClickRef = useRef(false);

  // Recalculate and clamp position on viewport resize
  useEffect(() => {
    const handleResize = () => {
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      setPosition(prev => {
        const clamped = clampLauncherPosition(prev, viewport, LAUNCHER_SIZE, LAUNCHER_MARGIN);
        savePosition(clamped);
        return clamped;
      });
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const handlePointerDown = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    // Only primary mouse button or touch/pen
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    dragStateRef.current = {
      active: true,
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startPosX: position.x,
      startPosY: position.y,
      moved: false,
    };
    suppressNextClickRef.current = false;

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture is unsupported
    }
  }, [position.x, position.y]);

  const handlePointerMove = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    const state = dragStateRef.current;
    if (!state.active || state.pointerId !== e.pointerId) return;

    const dx = e.clientX - state.startClientX;
    const dy = e.clientY - state.startClientY;

    if (!state.moved && Math.hypot(dx, dy) > DRAG_THRESHOLD_PX) {
      state.moved = true;
      setIsDragging(true);
    }

    if (state.moved) {
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      const next = clampLauncherPosition(
        { x: state.startPosX + dx, y: state.startPosY + dy },
        viewport,
        LAUNCHER_SIZE,
        LAUNCHER_MARGIN
      );
      setPosition(next);
    }
  }, []);

  const finishDrag = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    const state = dragStateRef.current;
    if (!state.active || state.pointerId !== e.pointerId) return;

    if (state.moved) {
      suppressNextClickRef.current = true;
      const dx = e.clientX - state.startClientX;
      const dy = e.clientY - state.startClientY;
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      const finalPos = clampLauncherPosition(
        { x: state.startPosX + dx, y: state.startPosY + dy },
        viewport,
        LAUNCHER_SIZE,
        LAUNCHER_MARGIN
      );
      setPosition(finalPos);
      savePosition(finalPos);
    }

    dragStateRef.current.active = false;
    dragStateRef.current.pointerId = null;
    setIsDragging(false);

    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore
    }
  }, []);

  const handleClick = useCallback((e: React.MouseEvent<HTMLButtonElement>) => {
    if (suppressNextClickRef.current) {
      e.preventDefault();
      e.stopPropagation();
      suppressNextClickRef.current = false;
      return;
    }
    onOpen();
  }, [onOpen]);

  // Determine which side tooltip should appear on so it stays inside the viewport
  const showTooltipLeft =
    typeof window === 'undefined' ? true : position.x > window.innerWidth / 2;

  return (
    <div
      className={`ai-launcher-anchor ${isDragging ? 'dragging' : ''}`}
      style={{
        transform: `translate3d(${position.x}px, ${position.y}px, 0)`,
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        className={`ai-fab-btn ${isDragging ? 'is-dragging' : ''}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        onClick={handleClick}
        aria-label={isMinimized ? 'Restore Beyond AI Assistant' : 'Open Beyond AI Portfolio Assistant'}
        title="Beyond AI — Click to chat, drag to move"
      >
        <div className="ai-fab-glow" aria-hidden="true" />
        <div className="ai-fab-pulse" aria-hidden="true" />
        <Bot className="ai-fab-icon" size={24} aria-hidden="true" />
        <span className="ai-launcher-online-dot" aria-hidden="true" title="Online" />
        {hasUnread && <span className="ai-fab-unread-dot" aria-label="Unread message" />}

        {!isDragging && (
          <div className={`ai-fab-tooltip ${showTooltipLeft ? 'left' : 'right'}`} aria-hidden="true">
            <Sparkles size={13} className="ai-tooltip-sparkle" />
            <span>{isMinimized ? 'Restore Beyond AI' : 'Beyond AI · Drag to move'}</span>
          </div>
        )}
      </button>
    </div>
  );
};
