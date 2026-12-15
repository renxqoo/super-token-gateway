import { ImageResponse } from 'next/og';

export function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const title = cleanText(searchParams.get('title'), 120) || 'OneAster';
  const description =
    cleanText(searchParams.get('description'), 200) ||
    'Unified AI model and token API gateway for text, image, video, and audio models.';
  const kicker = cleanText(searchParams.get('kicker'), 48) || 'AI MODEL GATEWAY';
  const fontSize = title.length > 52 ? 48 : 60;

  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: '64px 72px',
        background: 'linear-gradient(135deg, #0B0D11 0%, #111827 55%, #0D1017 100%)',
        color: '#ffffff',
        fontFamily: 'sans-serif',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <div
            style={{
              width: 44,
              height: 44,
              borderRadius: 12,
              background: '#ffffff',
              color: '#0B0D11',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 22,
              fontWeight: 800,
            }}
          >
            ✦
          </div>
          <div style={{ fontSize: 30, fontWeight: 700, letterSpacing: '-0.02em' }}>OneAster</div>
        </div>
        <div
          style={{
            padding: '8px 18px',
            borderRadius: 999,
            border: '1px solid rgba(56, 189, 248, 0.35)',
            background: 'rgba(56, 189, 248, 0.12)',
            color: '#7DD3FC',
            fontSize: 16,
            fontWeight: 600,
            letterSpacing: '0.12em',
          }}
        >
          {kicker}
        </div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 22, maxWidth: 980 }}>
        <div
          style={{
            fontSize,
            fontWeight: 700,
            lineHeight: 1.12,
            letterSpacing: '-0.03em',
            color: '#ffffff',
          }}
        >
          {title}
        </div>
        <div
          style={{
            fontSize: 26,
            lineHeight: 1.45,
            color: '#94A3B8',
          }}
        >
          {description}
        </div>
      </div>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          borderTop: '1px solid rgba(255, 255, 255, 0.12)',
          paddingTop: 24,
          fontSize: 20,
          color: '#CBD5E1',
        }}
      >
        <div>oneaster.ai</div>
        <div style={{ color: '#34D399' }}>Unified API · Transparent Token Pricing</div>
      </div>
    </div>,
    {
      width: 1200,
      height: 630,
      headers: {
        'Cache-Control': 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800',
        'X-Content-Type-Options': 'nosniff',
      },
    },
  );
}

function cleanText(raw: string | null, maxLength: number) {
  if (!raw) return '';
  return raw
    .replace(/\p{Cc}/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}
