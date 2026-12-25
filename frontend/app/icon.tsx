import { ImageResponse } from 'next/og';
import { BrandMark } from '@/components/landing/BrandMark';

export const contentType = 'image/png';

// Served at /icon/192 and /icon/512 (referenced by manifest.json and sw.js)
export function generateImageMetadata() {
  return [192, 512].map((size) => ({
    id: String(size),
    size: { width: size, height: size },
    contentType,
  }));
}

export default async function Icon({ id }: { id: Promise<string> }) {
  const size = Number(await id);

  return new ImageResponse(<BrandMark size={size} />, { width: size, height: size });
}
