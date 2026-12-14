'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from '../../lib/i18n';
import { useStudioLabels } from './studio-labels';

function seekToEnd(video: HTMLVideoElement, url: string, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const fail = () => reject(new Error('Unable to decode video'));
    signal.addEventListener('abort', fail, { once: true });
    video.addEventListener('error', fail, { signal, once: true });
    video.addEventListener(
      'loadedmetadata',
      () => {
        if (!Number.isFinite(video.duration) || video.duration <= 0) return fail();
        video.currentTime = Math.max(0, video.duration - 0.001);
      },
      { signal, once: true },
    );
    video.addEventListener('seeked', () => resolve(), { signal, once: true });
    video.muted = true;
    video.preload = 'auto';
    video.src = url;
  });
}

async function lastFrame(url: string, signal: AbortSignal) {
  const video = document.createElement('video');
  try {
    await seekToEnd(video, url, signal);
    signal.throwIfAborted();
    const { videoWidth: width, videoHeight: height } = video;
    if (!width || !height || width > 8192 || height > 8192 || width * height > 16_777_216)
      throw new Error('Invalid frame dimensions');
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas unavailable');
    context.drawImage(video, 0, 0);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('Unable to encode frame'))),
        'image/png',
      );
    });
  } finally {
    video.removeAttribute('src');
    video.load();
  }
}

export function StudioVideoFrame({ url }: { url: string }) {
  const t = useTranslations('playground');
  const labels = useStudioLabels();
  const [state, setState] = useState<'idle' | 'pending' | 'failed'>('idle');
  const active = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
    },
    [],
  );
  async function extract() {
    if (active.current) return;
    const task = new AbortController();
    active.current = task;
    const timer = setTimeout(() => task.abort(), 15000);
    task.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
    setState('pending');
    try {
      const frame = await lastFrame(url, task.signal);
      task.signal.throwIfAborted();
      const link = document.createElement('a');
      link.href = URL.createObjectURL(frame);
      link.download = 'oneaster-last-frame.png';
      try {
        link.click();
      } finally {
        URL.revokeObjectURL(link.href);
      }
      setState('idle');
    } catch {
      if (active.current === task) setState('failed');
    } finally {
      task.abort();
      active.current = null;
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <button
        type="button"
        className="rounded-full bg-surface-low px-3 py-1.5 font-medium text-on-surface-variant hover:bg-surface-container hover:text-foreground disabled:opacity-50"
        disabled={state === 'pending'}
        onClick={() => void extract()}
      >
        {labels('extract')}
      </button>
      {state === 'failed' && (
        <span role="alert" className="text-destructive">
          {t('historyAssetUnavailable')}
        </span>
      )}
    </div>
  );
}
