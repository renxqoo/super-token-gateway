export interface MediaPreviewItem {
  id: string;
  kind: 'image' | 'video';
  src?: string;
  alt: string;
  poster?: string;
  error?: string;
}

export interface MediaPreviewLabels {
  title: string;
  close: string;
  loading: string;
  error: string;
}
