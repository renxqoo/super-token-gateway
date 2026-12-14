import { ModelDocumentation, type ModelDocumentationProps } from '../index';
import { modelPageMessages } from '../testing/messages';

export function TestModelDocumentation({
  page,
  ...props
}: Pick<ModelDocumentationProps, 'page'> & Partial<Omit<ModelDocumentationProps, 'page'>>) {
  return (
    <ModelDocumentation
      page={page}
      messages={
        Object.entries(modelPageMessages).find(([locale]) => locale === page.locale)?.[1] ??
        modelPageMessages.en
      }
      dateLabels={{}}
      {...props}
    />
  );
}
