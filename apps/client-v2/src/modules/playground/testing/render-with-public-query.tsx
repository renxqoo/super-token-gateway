import type { ReactNode } from 'react';
import { render } from '@testing-library/react';
import { PublicQueryProvider } from '../../../lib/query';

export function renderWithPublicQuery(ui: ReactNode) {
  return render(ui, { wrapper: PublicQueryProvider });
}
