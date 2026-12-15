'use client';

import {
  useRef,
  useState,
  type PointerEvent,
  type RefObject,
  type Dispatch,
  type SetStateAction,
} from 'react';

interface View {
  key: string;
  scale: number;
  x: number;
  y: number;
}

export function useImageZoom(key: string, enabled: boolean) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const [stored, setView] = useState<View>({ key, scale: 1, x: 0, y: 0 });
  const view = stored.key === key ? stored : { key, scale: 1, x: 0, y: 0 };
  const dragHandlers = useImageDrag(view, enabled, {
    image: imageRef,
    viewport: viewportRef,
    setView,
  });
  function changeScale(scale: number) {
    setView(
      boundView(
        { ...view, scale: Math.max(0.3, Math.min(4, scale)) },
        imageRef.current,
        viewportRef.current,
      ),
    );
  }
  return {
    imageRef,
    viewportRef,
    dragHandlers,
    scale: view.scale,
    style: { transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` },
    controls: {
      zoomIn: () => changeScale((Math.floor(view.scale * 4) + 1) / 4),
      zoomOut: () => changeScale((Math.ceil(view.scale * 4) - 1) / 4),
      reset: () => setView({ key, scale: 1, x: 0, y: 0 }),
      toggle: () => changeScale(view.scale === 1 ? 2 : 1),
    },
  };
}

function useImageDrag(
  view: View,
  enabled: boolean,
  {
    image,
    viewport,
    setView,
  }: {
    image: RefObject<HTMLImageElement | null>;
    viewport: RefObject<HTMLDivElement | null>;
    setView: Dispatch<SetStateAction<View>>;
  },
) {
  const drag = useRef<DragStart | null>(null);
  return {
    onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
      if (!enabled || view.scale <= 1 || event.button !== 0) return;
      event.preventDefault();
      drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, view };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
      const start = drag.current;
      if (
        !enabled ||
        !start ||
        start.pointer !== event.pointerId ||
        start.view.key !== view.key ||
        start.view.scale !== view.scale
      )
        return;
      setView(
        boundView(
          {
            ...start.view,
            x: start.view.x + event.clientX - start.x,
            y: start.view.y + event.clientY - start.y,
          },
          image.current,
          viewport.current,
        ),
      );
    },
    onPointerUp: (event: PointerEvent<HTMLDivElement>) => endImageDrag(event, drag),
    onPointerCancel: (event: PointerEvent<HTMLDivElement>) => endImageDrag(event, drag),
    onLostPointerCapture: () => {
      drag.current = null;
    },
  };
}

function boundView(view: View, image: HTMLImageElement | null, viewport: HTMLDivElement | null) {
  if (!image?.naturalWidth || !image.naturalHeight || !viewport) return { ...view, x: 0, y: 0 };
  const fit = Math.min(
    viewport.clientWidth / image.naturalWidth,
    viewport.clientHeight / image.naturalHeight,
  );
  const x = Math.max(0, (image.naturalWidth * fit * view.scale - viewport.clientWidth) / 2);
  const y = Math.max(0, (image.naturalHeight * fit * view.scale - viewport.clientHeight) / 2);
  return { ...view, x: Math.max(-x, Math.min(x, view.x)), y: Math.max(-y, Math.min(y, view.y)) };
}

interface DragStart {
  pointer: number;
  x: number;
  y: number;
  view: View;
}

function endImageDrag(event: PointerEvent<HTMLDivElement>, drag: RefObject<DragStart | null>) {
  if (drag.current?.pointer !== event.pointerId) return;
  drag.current = null;
  if (event.currentTarget.hasPointerCapture(event.pointerId))
    event.currentTarget.releasePointerCapture(event.pointerId);
}
