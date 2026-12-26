'use client';

import { useRef } from 'react';
import { QRCodeCanvas } from 'qrcode.react';
import { ArrowDownTrayIcon } from '@heroicons/react/24/outline';

/** Side of the drawn code and of the downloaded image, before the screen's pixel ratio */
const IMAGE_SIZE = 512;
/** Side of the code on the page, in CSS pixels */
const DISPLAY_SIZE = 200;

interface ShortLinkQRCodeProps {
  /** The address the code opens */
  url: string;
  /** Names the downloaded file */
  slug: string;
}

/**
 * A QR code for a short link with a PNG download. The code is drawn in the
 * browser from the address itself, so it needs nothing from the server.
 */
export function ShortLinkQRCode({ url, slug }: ShortLinkQRCodeProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const handleDownload = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const anchor = document.createElement('a');
    anchor.href = canvas.toDataURL('image/png');
    anchor.download = `qr-${slug}.png`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  };

  return (
    <div className="flex flex-col items-center gap-4">
      {/* Always on white: scanners need dark modules on a light ground, also in dark mode */}
      <div className="rounded-lg bg-white p-2">
        <QRCodeCanvas
          ref={canvasRef}
          value={url}
          size={IMAGE_SIZE}
          level="M"
          marginSize={4}
          aria-label={`QR code for ${url}`}
          style={{ width: DISPLAY_SIZE, height: DISPLAY_SIZE }}
        />
      </div>
      <button
        type="button"
        onClick={handleDownload}
        className="flex items-center gap-2 rounded-lg border border-border bg-background px-4 py-2 text-sm font-medium text-foreground transition-all hover:border-primary/50 hover:bg-accent"
      >
        <ArrowDownTrayIcon className="h-4 w-4" aria-hidden="true" />
        Download PNG
      </button>
    </div>
  );
}
