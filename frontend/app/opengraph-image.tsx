import { ImageResponse } from 'next/og';
import { BrandMark } from '@/components/landing/BrandMark';
import { APP_NAME } from '@/lib/constants';

export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';
export const alt = `${APP_NAME} - URL Shortener`;

export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#f97316',
          color: '#ffffff',
        }}
      >
        <div style={{ display: 'flex', border: '8px solid #ffffff' }}>
          <BrandMark size={160} />
        </div>
        <div style={{ display: 'flex', marginTop: 40, fontSize: 96, fontWeight: 700 }}>
          {APP_NAME}
        </div>
        <div style={{ display: 'flex', marginTop: 16, fontSize: 40 }}>
          Short links with analytics
        </div>
      </div>
    ),
    size
  );
}
