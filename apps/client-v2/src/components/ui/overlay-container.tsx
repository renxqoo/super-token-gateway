'use client';

import { createContext, type RefObject } from 'react';

export const OverlayContainer = createContext<RefObject<HTMLElement | null> | undefined>(undefined);
