'use client';

import { useEffect, useRef, useState } from 'react';
import { preload } from 'react-dom';

const CROSSFADE_SECONDS = 2;
const REVEAL_MILLISECONDS = 450;
const HANDOFF_MARGIN_SECONDS = 0.08;
const SECOND_DECK_ARM_SECONDS = 2;
const IDLE_TIMEOUT_MILLISECONDS = 1200;
const FALLBACK_IDLE_DELAY_MILLISECONDS = 150;

interface DeckLoopState {
  active: number;
  fading: boolean;
  revealed: boolean;
  revealStart: number;
  secondArmed: boolean;
  failed: boolean;
  visible: boolean;
  rafId: number;
  disposed: boolean;
}

function smoothstep(value: number) {
  const clamped = Math.min(1, Math.max(0, value));
  return clamped * clamped * (3 - 2 * clamped);
}

function playMuted(video: HTMLVideoElement) {
  video.muted = true;
  void video.play().catch(() => {});
}

function hasConstrainedNetwork() {
  const connection: unknown = Reflect.get(navigator, 'connection');
  if (typeof connection !== 'object' || connection === null) return false;
  if (Reflect.get(connection, 'saveData') === true) return true;
  const effectiveType: unknown = Reflect.get(connection, 'effectiveType');
  return effectiveType === 'slow-2g' || effectiveType === '2g';
}

function shouldLoadHeroVideo() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
  return !hasConstrainedNetwork();
}

function scheduleVideoActivation(onActivate: () => void) {
  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(onActivate, { timeout: IDLE_TIMEOUT_MILLISECONDS });
    return () => window.cancelIdleCallback(id);
  }
  const timer = window.setTimeout(onActivate, FALLBACK_IDLE_DELAY_MILLISECONDS);
  return () => window.clearTimeout(timer);
}

function updateReveal(state: DeckLoopState, curr: HTMLVideoElement, now: number) {
  if (state.revealed || state.fading) return;
  if (curr.readyState < 3 || curr.currentTime <= 0.04) return;
  if (state.revealStart === 0) state.revealStart = now;
  const progress = smoothstep((now - state.revealStart) / REVEAL_MILLISECONDS);
  curr.style.zIndex = '2';
  curr.style.opacity = String(progress);
  if (progress >= 1) state.revealed = true;
}

function handoffDecks(state: DeckLoopState, curr: HTMLVideoElement, next: HTMLVideoElement) {
  next.style.zIndex = '2';
  next.style.opacity = '1';
  curr.pause();
  curr.currentTime = 0;
  curr.style.zIndex = '1';
  curr.style.opacity = '0';
  state.active = 1 - state.active;
  state.fading = false;
  state.revealed = true;
}

function updateCrossfade(
  state: DeckLoopState,
  decks: readonly [HTMLVideoElement, HTMLVideoElement],
  armSecondDeck: () => void,
) {
  const curr = decks[state.active];
  const next = decks[1 - state.active];
  const { duration, currentTime, ended } = curr;
  if (!Number.isFinite(duration) || duration <= CROSSFADE_SECONDS * 2) return;
  if (!state.secondArmed && currentTime >= SECOND_DECK_ARM_SECONDS) armSecondDeck();
  const remaining = duration - currentTime;
  if (!state.fading && remaining <= CROSSFADE_SECONDS && next.readyState >= 2) {
    state.fading = true;
    next.currentTime = 0;
    next.style.zIndex = '3';
    next.style.opacity = '0';
    playMuted(next);
  }
  if (state.fading) {
    const progress = smoothstep((CROSSFADE_SECONDS - remaining) / CROSSFADE_SECONDS);
    next.style.zIndex = '3';
    next.style.opacity = String(progress);
    curr.style.zIndex = '2';
    curr.style.opacity = '1';
    if ((remaining <= HANDOFF_MARGIN_SECONDS || ended) && next.readyState >= 2) {
      handoffDecks(state, curr, next);
    }
    return;
  }
  if (ended) {
    curr.currentTime = 0;
    playMuted(curr);
  }
}

function startDualDeckLoop(
  container: HTMLDivElement,
  decks: readonly [HTMLVideoElement, HTMLVideoElement],
) {
  const state: DeckLoopState = {
    active: 0,
    fading: false,
    revealed: false,
    revealStart: 0,
    secondArmed: false,
    failed: false,
    visible: true,
    rafId: 0,
    disposed: false,
  };

  const [first, second] = decks;
  first.style.zIndex = '2';
  first.style.opacity = '0';
  second.style.zIndex = '1';
  second.style.opacity = '0';
  second.muted = true;
  second.pause();

  function armSecondDeck() {
    if (state.secondArmed || state.disposed || state.failed) return;
    state.secondArmed = true;
    const url = decks[0].getAttribute('src');
    if (!url) return;
    second.src = url;
    second.preload = 'auto';
    second.load();
  }

  function suspend() {
    window.cancelAnimationFrame(state.rafId);
    first.pause();
    second.pause();
  }

  function failToPoster() {
    state.failed = true;
    first.style.opacity = '0';
    second.style.opacity = '0';
    suspend();
  }

  function step(now: number) {
    if (state.disposed || state.failed || !state.visible) return;
    updateReveal(state, decks[state.active], now);
    updateCrossfade(state, decks, armSecondDeck);
    state.rafId = window.requestAnimationFrame(step);
  }

  function resume() {
    if (state.disposed || state.failed || document.hidden || !state.visible) return;
    playMuted(decks[state.active]);
    if (state.fading) playMuted(decks[1 - state.active]);
    window.cancelAnimationFrame(state.rafId);
    state.rafId = window.requestAnimationFrame(step);
  }

  function handleVisibility() {
    if (document.hidden) suspend();
    else resume();
  }

  function handlePrimaryError() {
    if (state.active === 0) failToPoster();
  }

  function handleSecondaryError() {
    if (state.active === 1) {
      failToPoster();
      return;
    }
    state.fading = false;
    second.style.opacity = '0';
  }

  first.addEventListener('canplaythrough', armSecondDeck);
  first.addEventListener('error', handlePrimaryError);
  second.addEventListener('error', handleSecondaryError);
  document.addEventListener('visibilitychange', handleVisibility);

  let observer: IntersectionObserver | null = null;
  if (typeof IntersectionObserver !== 'undefined') {
    observer = new IntersectionObserver(
      ([entry]) => {
        state.visible = entry?.isIntersecting ?? false;
        if (state.visible) resume();
        else suspend();
      },
      { threshold: 0.05 },
    );
    observer.observe(container);
  }
  resume();

  return () => {
    state.disposed = true;
    first.removeEventListener('canplaythrough', armSecondDeck);
    first.removeEventListener('error', handlePrimaryError);
    second.removeEventListener('error', handleSecondaryError);
    document.removeEventListener('visibilitychange', handleVisibility);
    observer?.disconnect();
    suspend();
  };
}

export function HeroVideoBackdrop({ src, poster }: { src: string; poster: string }) {
  preload(poster, { as: 'image', fetchPriority: 'high' });

  const containerRef = useRef<HTMLDivElement>(null);
  const deckARef = useRef<HTMLVideoElement>(null);
  const deckBRef = useRef<HTMLVideoElement>(null);
  const [allowVideo, setAllowVideo] = useState(false);

  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    let cancelIdle: (() => void) | null = null;

    function sync() {
      cancelIdle?.();
      cancelIdle = null;
      if (!shouldLoadHeroVideo()) {
        setAllowVideo(false);
        return;
      }
      cancelIdle = scheduleVideoActivation(() => setAllowVideo(true));
    }

    sync();
    query.addEventListener('change', sync);
    return () => {
      cancelIdle?.();
      query.removeEventListener('change', sync);
    };
  }, []);

  useEffect(() => {
    if (!allowVideo) return () => {};
    const container = containerRef.current;
    const deckA = deckARef.current;
    const deckB = deckBRef.current;
    if (!container || !deckA || !deckB) return () => {};
    return startDualDeckLoop(container, [deckA, deckB]);
  }, [allowVideo]);

  return (
    <div
      ref={containerRef}
      className="pointer-events-none absolute inset-x-0 top-0 z-0 h-full max-h-(--backdrop-height) overflow-hidden [--backdrop-height:920px] [overflow-anchor:none] sm:[--backdrop-height:1000px] lg:[--backdrop-height:100%]"
      aria-hidden="true"
    >
      <div className="relative h-(--backdrop-height)">
        <div className="absolute inset-x-0 bottom-0 h-[112%] lg:h-[116%] dark:opacity-50">
          <img className="size-full object-cover" src={poster} alt="" />
          {allowVideo && (
            <>
              <video
                ref={deckARef}
                src={src}
                poster={poster}
                muted
                playsInline
                preload="auto"
                disablePictureInPicture
                className="absolute inset-0 size-full object-cover object-center opacity-0"
              />
              <video
                ref={deckBRef}
                poster={poster}
                muted
                playsInline
                preload="none"
                disablePictureInPicture
                className="absolute inset-0 size-full object-cover object-center opacity-0"
              />
            </>
          )}
        </div>
        <div className="absolute inset-0 z-10 bg-linear-to-b from-blue-200/35 via-white/25 via-40% to-transparent to-58% dark:from-canvas/55 dark:via-canvas/50 dark:to-canvas/85" />
      </div>
      <div className="absolute inset-x-0 bottom-0 z-10 h-48 bg-gradient-to-b from-transparent via-[#F5F6F8]/80 to-[#F5F6F8] dark:via-canvas/80 dark:to-canvas" />
    </div>
  );
}
