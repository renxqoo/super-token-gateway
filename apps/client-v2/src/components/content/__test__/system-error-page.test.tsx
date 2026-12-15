import { render, screen } from '@testing-library/react';

import { expect, test } from 'vitest';
import { SystemErrorPage } from '../system-error-page';

test('render recovery links back to the original page rather than reloading the error address', () => {
  render(
    <SystemErrorPage
      status={503}
      locale="zh"
      retryHref="/zh/models/image-model?catalog=%2Fmodels"
    />,
  );
  expect(screen.getByRole('link', { name: '重新加载' })).toHaveAttribute(
    'href',
    '/zh/models/image-model?catalog=%2Fmodels',
  );
  expect(screen.queryByRole('button', { name: '重新加载' })).not.toBeInTheDocument();
});
