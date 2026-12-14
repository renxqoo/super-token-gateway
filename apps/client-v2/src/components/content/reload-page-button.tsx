'use client';

import { RotateCw } from 'lucide-react';
import { Button } from '../ui/button';

export function ReloadPageButton({ label }: { label: string }) {
  return (
    <Button
      variant="outline"
      className="w-full rounded-full px-6 sm:w-auto"
      onClick={() => window.location.reload()}
    >
      <RotateCw aria-hidden="true" />
      {label}
    </Button>
  );
}
