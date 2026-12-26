import QRCode from 'qrcode';
import { logger } from './logger';

/**
 * QR Code Generation Options
 */
interface QRCodeOptions {
  size?: number;
  margin?: number;
  errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H';
  format?: 'png' | 'svg' | 'utf8' | 'dataURL';
}

/**
 * Generate QR code for a URL
 * @param url - The URL to encode in the QR code
 * @param options - QR code generation options
 * @returns Base64 encoded QR code image (data URL)
 */
export const generateQRCode = async (
  url: string,
  options: QRCodeOptions = {}
): Promise<string> => {
  try {
    const {
      size = parseInt(process.env.QR_CODE_SIZE || '300', 10),
      margin = parseInt(process.env.QR_CODE_MARGIN || '4', 10),
      errorCorrectionLevel = (process.env.QR_CODE_ERROR_CORRECTION || 'M') as 'L' | 'M' | 'Q' | 'H',
    } = options;

    // Validate URL
    if (!url || typeof url !== 'string') {
      throw new Error('Invalid URL provided for QR code generation');
    }

    // Generate QR code as data URL (base64 PNG)
    const qrCodeDataURL = await QRCode.toDataURL(url, {
      width: size,
      margin,
      errorCorrectionLevel,
      type: 'image/png',
    });

    logger.debug(`QR code generated (${qrCodeDataURL.length} bytes)`);

    return qrCodeDataURL;
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    throw new Error(`Failed to generate QR code: ${errorMessage}`, { cause: error });
  }
};

/**
 * Generate QR code as SVG string
 * @param url - The URL to encode
 * @returns SVG string
 */
export const generateQRCodeSVG = async (url: string): Promise<string> => {
  try {
    const size = parseInt(process.env.QR_CODE_SIZE || '300', 10);
    const margin = parseInt(process.env.QR_CODE_MARGIN || '4', 10);
    const errorCorrectionLevel = (process.env.QR_CODE_ERROR_CORRECTION || 'M') as 'L' | 'M' | 'Q' | 'H';

    const svg = await QRCode.toString(url, {
      type: 'svg',
      width: size,
      margin,
      errorCorrectionLevel,
    });

    return svg;
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    throw new Error(`Failed to generate QR code SVG: ${errorMessage}`, { cause: error });
  }
};

/**
 * Generate QR code as PNG Buffer (for file saving)
 * @param url - The URL to encode
 * @returns PNG Buffer
 */
export const generateQRCodeBuffer = async (url: string): Promise<Buffer> => {
  try {
    const size = parseInt(process.env.QR_CODE_SIZE || '300', 10);
    const margin = parseInt(process.env.QR_CODE_MARGIN || '4', 10);
    const errorCorrectionLevel = (process.env.QR_CODE_ERROR_CORRECTION || 'M') as 'L' | 'M' | 'Q' | 'H';

    const buffer = await QRCode.toBuffer(url, {
      width: size,
      margin,
      errorCorrectionLevel,
      type: 'png',
    });

    return buffer;
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    throw new Error(`Failed to generate QR code buffer: ${errorMessage}`, { cause: error });
  }
};

/**
 * Whether the server draws QR codes. They are part of every plan, so they are on unless
 * the installation switches them off with QR_CODE_ENABLED=false; ENABLE_QR_CODES is an
 * older name for the same switch. When both names are set, one `true` is enough.
 */
export const isQRCodeEnabled = (): boolean => {
  const settings = [process.env.QR_CODE_ENABLED, process.env.ENABLE_QR_CODES].map((value) =>
    value?.trim().toLowerCase()
  );
  return settings.includes('true') || !settings.includes('false');
};
