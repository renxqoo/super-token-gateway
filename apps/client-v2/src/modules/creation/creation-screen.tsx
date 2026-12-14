'use client';

import { ContentEmpty } from '../../components/content/content-empty';
import { AudioPlayground } from '../playground/audio';
import { ImagePlayground } from '../playground/image';
import { TextPlayground } from '../playground/text';
import { VideoPlayground } from '../playground/video';
import type { CreationData } from './contract';
import { CreationNavigation } from './creation-navigation';
import { StudioToolbar } from './studio-toolbar';

function studioKey({ studio, chat, audio, kind }: CreationData) {
  const model = (studio ?? audio ?? chat)?.model;
  return model ? JSON.stringify([kind, model.locale, model.slug, model.id]) : kind;
}

export function CreationScreen({ data }: { data: CreationData }) {
  const { studio, kind, chat, audio } = data;
  const key = studioKey(data);
  const navigation = {
    renderHeader: (locked: boolean, topUp?: () => void, retain?: () => string | undefined) => (
      <StudioToolbar data={data} locked={locked} topUp={topUp} retain={retain} />
    ),
    renderNavigation: (locked: boolean) => <CreationNavigation data={data} locked={locked} />,
  };
  let content;
  if (kind === 'text' && chat) {
    content = <TextPlayground {...chat} {...navigation} />;
  } else if (kind === 'audio' && audio) {
    content = <AudioPlayground {...audio} {...navigation} />;
  } else if (studio && kind === 'image') {
    content = (
      <ImagePlayground
        {...studio}
        {...navigation}
        capabilities={studio.capabilities?.kind === 'image' ? studio.capabilities : undefined}
        presentation="creation"
      />
    );
  } else if (studio && kind === 'video') {
    content = (
      <VideoPlayground
        {...studio}
        {...navigation}
        capabilities={studio.capabilities?.kind === 'video' ? studio.capabilities : undefined}
        presentation="creation"
      />
    );
  } else {
    content = (
      <>
        {navigation.renderHeader(false)}
        <div className="mx-auto mt-6 max-w-lg rounded-3xl bg-card p-6 ambient-shadow">
          {navigation.renderNavigation(false)}
          {data.models.length > 0 && <ContentEmpty variant="unavailable" />}
        </div>
      </>
    );
  }
  return (
    <main
      id="main"
      className="min-h-[calc(100dvh-4rem)] bg-canvas text-foreground [&_.rounded-full]:rounded-[9999px]"
    >
      <div id="studio" key={key}>
        {content}
      </div>
    </main>
  );
}
