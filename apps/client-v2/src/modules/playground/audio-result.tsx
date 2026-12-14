'use client';
import { useContext } from 'react';
import { AudioPreview } from '../../components/ui/audio-preview';
import { useTranslations } from '../../lib/i18n';
import { useWorkspaceLabels } from './workspace-labels';
import { PlaybackContext } from './speech-panel';
import type { Generation } from './media-request';

export function AudioResult({
  url,
  title,
  script,
  item,
  onPrompt,
}: {
  url: string;
  title: string;
  script: string;
  item?: Generation;
  onPrompt?: (text: string) => void;
}) {
  const playback = useContext(PlaybackContext);
  const labels = useWorkspaceLabels();
  const t = useTranslations('playground');
  const format = item?.type === 'audio/mpeg' ? 'mp3' : item?.type.split('/')[1];
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-4">
      <div className="my-auto">
        <AudioPreview
          key={url}
          url={url}
          title={title}
          rate={playback?.rate}
          onRate={playback?.setRate}
          onPlayer={playback?.setPlayer}
          onPlaying={playback?.setPlaying}
          labels={{
            audio: labels('preview'),
            play: labels('play'),
            pause: labels('pause'),
            position: labels('position'),
            volume: labels('volume'),
            speed: labels('speed'),
            failed: t('playbackFailed'),
          }}
        >
          {script && (
            <div className="mt-5 min-h-20 max-h-44 overflow-y-auto rounded-xl bg-white/[0.045] p-4 text-start text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere text-white/65">
              {onPrompt ? (
                <button
                  type="button"
                  title={t('usePrompt')}
                  aria-label={`${t('usePrompt')}: ${script}`}
                  onClick={() => onPrompt(script)}
                  className="w-full text-start hover:underline"
                >
                  {script}
                </button>
              ) : (
                script
              )}
            </div>
          )}
        </AudioPreview>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 text-xs font-medium">
        <span className="min-w-20 flex-1 truncate font-mono-tabular text-white/60" title={title}>
          {item ? format?.toUpperCase() : t('examples')}
        </span>
        <button
          type="button"
          className="rounded-full bg-white/10 px-3.5 py-1.5 disabled:cursor-not-allowed"
          disabled
          title={labels('unsupported')}
        >
          {labels('copyStream')}
        </button>
        {item ? (
          <a
            className="rounded-full bg-white px-3.5 py-1.5 font-semibold text-obsidian"
            href={url}
            download={`oneaster-audio.${format}`}
            aria-label={t('download')}
          >
            {t('download')} {format?.toUpperCase()}
          </a>
        ) : (
          <button
            type="button"
            disabled
            className="rounded-full bg-white px-3.5 py-1.5 font-semibold text-obsidian disabled:cursor-not-allowed"
          >
            {t('download')}
          </button>
        )}
      </div>
    </div>
  );
}
