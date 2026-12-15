import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'OneAster',
    short_name: 'OneAster',
    description: 'Unified AI model and token API platform for developers and teams.',
    start_url: '/',
    display: 'standalone',
    background_color: '#F5F6F8',
    theme_color: '#0B0D11',
    icons: [
      { src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml' },
      { src: '/apple-icon', sizes: '180x180', type: 'image/png' },
    ],
  };
}
