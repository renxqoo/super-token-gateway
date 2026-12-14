import type { ReactNode } from 'react';
import { notFound } from 'next/navigation';
import { isUuid } from '../../../../../lib/validation';

export default async function TeamWorkspaceLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string; teamId: string }>;
}) {
  const { teamId } = await params;
  if (!isUuid(teamId) || teamId !== teamId.toLowerCase()) notFound();
  return children;
}
