'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '../../components/ui/button';
import { Icon } from '../../components/ui/icon';

export function CopyButton({
  text,
  label,
  disabled = false,
}: {
  text: string;
  label: string;
  disabled?: boolean;
}) {
  const t = useTranslations('cmsModel');
  const [feedback, setFeedback] = useState<{
    text: string;
    status: 'copied' | 'copyFailed';
  } | null>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback({ text, status: 'copied' });
    } catch {
      setFeedback({ text, status: 'copyFailed' });
    }
  }
  return (
    <div className="min-w-0">
      <Button
        variant="outline"
        onClick={() => {
          void copy();
        }}
        disabled={disabled}
        className="min-h-10 text-xs"
      >
        <Icon name="copy" />
        {label}
      </Button>
      <p role="status" className="mt-1 max-w-64 text-xs leading-5 text-muted-foreground">
        {feedback?.text === text ? t(feedback.status) : ''}
      </p>
    </div>
  );
}
