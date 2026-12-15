import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

Object.defineProperty(window, 'scrollTo', { writable: true, value: vi.fn() });
Object.defineProperty(Element.prototype, 'scrollIntoView', { writable: true, value: vi.fn() });

const resizeObserver = vi.fn(function createResizeObserver() {
  return { observe: vi.fn(), unobserve: vi.fn(), disconnect: vi.fn() };
});
vi.stubGlobal('ResizeObserver', resizeObserver);

const intersectionObserver = vi.fn(function createIntersectionObserver() {
  return { observe: vi.fn(), unobserve: vi.fn(), disconnect: vi.fn() };
});
vi.stubGlobal('IntersectionObserver', intersectionObserver);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  for (const cookie of document.cookie.split(';')) {
    const [name] = cookie.split('=');
    document.cookie = `${name}=; Max-Age=0; Path=/`;
  }
  localStorage.clear();
  window.history.replaceState(null, '', '/');
  document.body.style.overflow = '';
  vi.useRealTimers();
});
