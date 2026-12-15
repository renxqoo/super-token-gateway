'use client';

import { useMemo, type ReactNode } from 'react';
import { NextIntlClientProvider, useLocale, useMessages, useTranslations } from 'next-intl';

export function HomeUiProvider({ children }: { children: ReactNode }) {
  const locale = useLocale();
  const publishedDisplay = useTranslations('homeDisplay');
  const messages = useMessages();
  const publishedCatalog = useTranslations('catalog');
  const publishedCmsModel = useTranslations('cmsModel');
  const publishedFeedback = useTranslations('site.contentFeedback');
  const exploreModel: unknown = publishedCatalog.raw('viewDetails');
  if (typeof exploreModel !== 'string') throw new Error('Published model link label is invalid');
  const mergedMessages = useMemo(() => {
    const catalog = messageTranslator(publishedCatalog);
    const content = messageTranslator(publishedCmsModel);
    const feedback = messageTranslator(publishedFeedback);
    const display = messageTranslator(publishedDisplay);
    const categories = Object.fromEntries(
      ['text', 'image', 'video', 'audio'].map((key) => [
        key,
        catalog(`publishedCategories.${key}`),
      ]),
    );
    return {
      ...messages,
      homeUi: {
        showcase: {
          ...categories,
          label: catalog('publishedFilters.output'),
          exploreModel,
          empty: feedback('emptyDescription'),
          unavailable: feedback('unavailableDescription'),
          noExample: content('noContent'),
          mediaUnavailable: content('mediaUnavailable'),
          recordedOutput: content('exampleVerifiedOutput'),
          illustration: content('exampleIllustration'),
          illustratedSource: `${content('exampleIllustration')} · {source}`,
          recordedExample: content('exampleVerifiedOutput'),
          illustrativeExample: content('exampleIllustration'),
          example: content('examples'),
          featuredModel: catalog('sort.featured'),
          inputSummary: `${content('samplePrompt')}: {prompt}`,
          prompt: content('samplePrompt'),
          output: content('exampleOutput'),
          playVideo: display('playVideo'),
          pauseVideo: display('pauseVideo'),
          playbackPosition: display('playbackPosition'),
          volume: display('volume'),
          audioPreview: display('audioPreview'),
          fullScreen: display('fullScreen'),
        },
        catalog: {
          ...categories,
          featured: catalog('sort.featured'),
          empty: feedback('emptyDescription'),
          unavailable: feedback('unavailableDescription'),
          loading: catalog('loadingMore'),
          videoStartingUnit: catalog('directory.perSecond'),
          standardPrice: content('listPrice'),
          priceCategories: {
            input: catalog('input'),
            output: catalog('output'),
            image: categories.image,
            video: categories.video,
          },
          priceUnits: {
            million_tokens: `${content('unitCredit')} / 1M ${content('unitToken')}`,
            image: `${content('unitCredit')} / ${content('unitImage', { count: 1 })}`,
            second: `${content('unitCredit')} / ${content('unitSecond')}`,
          },
          tasks: Object.fromEntries(
            [
              ['chat', 'chat'],
              ['reasoning', 'reasoning'],
              ['coding', 'coding'],
              ['imageGeneration', 'image-generation'],
              ['imageEditing', 'image-editing'],
              ['videoGeneration', 'video-generation'],
              ['speechRecognition', 'speech-recognition'],
              ['speechGeneration', 'speech-generation'],
            ].map(([key, task]) => [key, catalog(`publishedTasks.${task}`)]),
          ),
        },
        api: {
          modalities: content('apiRequestExamples'),
          modality: `{medium} · ${content('apiDocumentation')}`,
          language: content('language'),
          requirements: display('requirements'),
          copy: content('apiCopyCode'),
          codeLabel: `{language} · ${content('apiRequestExamples')}`,
          copied: content('copied'),
          copyFailed: content('copyFailed'),
          loading: catalog('loadingMore'),
        },
      },
    };
  }, [
    messages,
    publishedDisplay,
    exploreModel,
    publishedCatalog,
    publishedCmsModel,
    publishedFeedback,
  ]);
  return (
    <NextIntlClientProvider locale={locale} messages={mergedMessages}>
      {children}
    </NextIntlClientProvider>
  );
}

function messageTranslator(translate: ReturnType<typeof useTranslations>) {
  return (...args: Parameters<typeof translate>) =>
    translate(...args)
      .replace(/'/g, "''")
      .replace(/[{}](?:[\s\S]*[{}])?/, (value) => `'${value}'`);
}
