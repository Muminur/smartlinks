import * as QRCode from 'qrcode';
import {
  generateQRCode,
  generateQRCodeSVG,
  generateQRCodeBuffer,
  isQRCodeEnabled,
} from '../../../src/utils/qrGenerator';
import { logger } from '../../../src/utils/logger';

// Mock QRCode library
jest.mock('qrcode', () => ({
  toDataURL: jest.fn(),
  toString: jest.fn(),
  toBuffer: jest.fn(),
}));

// Mock logger
jest.mock('../../../src/utils/logger', () => ({
  logger: {
    debug: jest.fn(),
    error: jest.fn(),
  },
}));

describe('QR Generator', () => {
  const mockQRCode = QRCode as jest.Mocked<typeof QRCode>;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('generateQRCode', () => {
    it('should generate QR code as base64 data URL', async () => {
      const mockDataURL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAA...';
      (mockQRCode.toDataURL as jest.Mock).mockResolvedValue(mockDataURL);

      const url = 'https://example.com/test';
      const result = await generateQRCode(url);

      expect(result).toBe(mockDataURL);
      expect(mockQRCode.toDataURL).toHaveBeenCalledWith(
        url,
        expect.objectContaining({
          width: expect.any(Number),
          margin: expect.any(Number),
          errorCorrectionLevel: expect.any(String),
          type: 'image/png',
        })
      );
      expect(logger.debug).toHaveBeenCalled();
    });

    it('should generate QR code with custom size', async () => {
      const mockDataURL = 'data:image/png;base64,test';
      (mockQRCode.toDataURL as jest.Mock).mockResolvedValue(mockDataURL);

      await generateQRCode('https://example.com', { size: 500 });

      expect(mockQRCode.toDataURL).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          width: 500,
        })
      );
    });

    it('should generate QR code with custom margin', async () => {
      const mockDataURL = 'data:image/png;base64,test';
      (mockQRCode.toDataURL as jest.Mock).mockResolvedValue(mockDataURL);

      await generateQRCode('https://example.com', { margin: 2 });

      expect(mockQRCode.toDataURL).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          margin: 2,
        })
      );
    });

    it('should generate QR code with custom error correction level', async () => {
      const mockDataURL = 'data:image/png;base64,test';
      (mockQRCode.toDataURL as jest.Mock).mockResolvedValue(mockDataURL);

      await generateQRCode('https://example.com', { errorCorrectionLevel: 'H' });

      expect(mockQRCode.toDataURL).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          errorCorrectionLevel: 'H',
        })
      );
    });

    it('should use environment variables for default options', async () => {
      const originalSize = process.env.QR_CODE_SIZE;
      const originalMargin = process.env.QR_CODE_MARGIN;
      const originalErrorCorrection = process.env.QR_CODE_ERROR_CORRECTION;

      process.env.QR_CODE_SIZE = '400';
      process.env.QR_CODE_MARGIN = '3';
      process.env.QR_CODE_ERROR_CORRECTION = 'Q';

      const mockDataURL = 'data:image/png;base64,test';
      (mockQRCode.toDataURL as jest.Mock).mockResolvedValue(mockDataURL);

      await generateQRCode('https://example.com');

      expect(mockQRCode.toDataURL).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          width: 400,
          margin: 3,
          errorCorrectionLevel: 'Q',
        })
      );

      // Restore environment variables
      process.env.QR_CODE_SIZE = originalSize;
      process.env.QR_CODE_MARGIN = originalMargin;
      process.env.QR_CODE_ERROR_CORRECTION = originalErrorCorrection;
    });

    it('should handle long URLs', async () => {
      const longUrl = 'https://example.com/' + 'a'.repeat(1000);
      const mockDataURL = 'data:image/png;base64,test';
      (mockQRCode.toDataURL as jest.Mock).mockResolvedValue(mockDataURL);

      const result = await generateQRCode(longUrl);

      expect(result).toBe(mockDataURL);
      expect(mockQRCode.toDataURL).toHaveBeenCalledWith(longUrl, expect.any(Object));
    });

    it('should handle special characters in URL', async () => {
      const urlWithSpecialChars = 'https://example.com/path?query=test&param=value#anchor';
      const mockDataURL = 'data:image/png;base64,test';
      (mockQRCode.toDataURL as jest.Mock).mockResolvedValue(mockDataURL);

      const result = await generateQRCode(urlWithSpecialChars);

      expect(result).toBe(mockDataURL);
    });

    it('should throw error for invalid URL', async () => {
      await expect(generateQRCode('')).rejects.toThrow(
        'Invalid URL provided for QR code generation'
      );

      await expect(generateQRCode(null as any)).rejects.toThrow(
        'Invalid URL provided for QR code generation'
      );
    });

    it('should throw error on QR generation failure', async () => {
      (mockQRCode.toDataURL as jest.Mock).mockRejectedValue(new Error('QR generation failed'));

      await expect(generateQRCode('https://example.com')).rejects.toThrow(
        'Failed to generate QR code: QR generation failed'
      );

      expect(logger.error).not.toHaveBeenCalled();
    });

    it('should handle unknown error types', async () => {
      (mockQRCode.toDataURL as jest.Mock).mockRejectedValue('String error');

      await expect(generateQRCode('https://example.com')).rejects.toThrow(
        'Failed to generate QR code: Unknown error'
      );
    });
  });

  describe('generateQRCodeSVG', () => {
    it('should generate QR code as SVG string', async () => {
      const mockSVG = '<svg>...</svg>';
      (mockQRCode.toString as jest.Mock).mockResolvedValue(mockSVG);

      const result = await generateQRCodeSVG('https://example.com');

      expect(result).toBe(mockSVG);
      expect(mockQRCode.toString).toHaveBeenCalledWith(
        'https://example.com',
        expect.objectContaining({
          type: 'svg',
          width: expect.any(Number),
          margin: expect.any(Number),
          errorCorrectionLevel: expect.any(String),
        })
      );
    });

    it('should use environment variables for SVG generation', async () => {
      const originalSize = process.env.QR_CODE_SIZE;
      process.env.QR_CODE_SIZE = '250';

      const mockSVG = '<svg>...</svg>';
      (mockQRCode.toString as jest.Mock).mockResolvedValue(mockSVG);

      await generateQRCodeSVG('https://example.com');

      expect(mockQRCode.toString).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          width: 250,
        })
      );

      process.env.QR_CODE_SIZE = originalSize;
    });

    it('should throw error on SVG generation failure', async () => {
      (mockQRCode.toString as jest.Mock).mockRejectedValue(new Error('SVG generation failed'));

      await expect(generateQRCodeSVG('https://example.com')).rejects.toThrow(
        'Failed to generate QR code SVG: SVG generation failed'
      );

      expect(logger.error).not.toHaveBeenCalled();
    });
  });

  describe('generateQRCodeBuffer', () => {
    it('should generate QR code as PNG buffer', async () => {
      const mockBuffer = Buffer.from('test');
      (mockQRCode.toBuffer as jest.Mock).mockResolvedValue(mockBuffer);

      const result = await generateQRCodeBuffer('https://example.com');

      expect(result).toBe(mockBuffer);
      expect(mockQRCode.toBuffer).toHaveBeenCalledWith(
        'https://example.com',
        expect.objectContaining({
          type: 'png',
          width: expect.any(Number),
          margin: expect.any(Number),
          errorCorrectionLevel: expect.any(String),
        })
      );
    });

    it('should use environment variables for buffer generation', async () => {
      const originalMargin = process.env.QR_CODE_MARGIN;
      process.env.QR_CODE_MARGIN = '5';

      const mockBuffer = Buffer.from('test');
      (mockQRCode.toBuffer as jest.Mock).mockResolvedValue(mockBuffer);

      await generateQRCodeBuffer('https://example.com');

      expect(mockQRCode.toBuffer).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          margin: 5,
        })
      );

      process.env.QR_CODE_MARGIN = originalMargin;
    });

    it('should throw error on buffer generation failure', async () => {
      (mockQRCode.toBuffer as jest.Mock).mockRejectedValue(new Error('Buffer generation failed'));

      await expect(generateQRCodeBuffer('https://example.com')).rejects.toThrow(
        'Failed to generate QR code buffer: Buffer generation failed'
      );

      expect(logger.error).not.toHaveBeenCalled();
    });
  });

  describe('isQRCodeEnabled', () => {
    it('should return true when QR_CODE_ENABLED is true', () => {
      const originalEnabled = process.env.QR_CODE_ENABLED;
      process.env.QR_CODE_ENABLED = 'true';

      expect(isQRCodeEnabled()).toBe(true);

      process.env.QR_CODE_ENABLED = originalEnabled;
    });

    it('should return true when ENABLE_QR_CODES is true', () => {
      const originalEnabled = process.env.ENABLE_QR_CODES;
      process.env.ENABLE_QR_CODES = 'true';

      expect(isQRCodeEnabled()).toBe(true);

      process.env.ENABLE_QR_CODES = originalEnabled;
    });

    describe('with the switch set as an installation may have it', () => {
      const NAMES = ['QR_CODE_ENABLED', 'ENABLE_QR_CODES'] as const;
      const original = NAMES.map((name) => process.env[name]);

      afterEach(() => {
        NAMES.forEach((name, index) => {
          if (original[index] === undefined) delete process.env[name];
          else process.env[name] = original[index];
        });
      });

      // QR codes are part of every plan: they are on unless they are switched off
      it.each<[string | undefined, string | undefined, boolean]>([
        [undefined, undefined, true],
        ['', undefined, true],
        ['true', undefined, true],
        [undefined, 'true', true],
        ['false', undefined, false],
        [undefined, 'false', false],
        ['false', 'false', false],
        ['FALSE', undefined, false],
        [' false ', undefined, false],
        // One `true` is enough when both names are set, as it always was
        ['false', 'true', true],
        ['true', 'false', true],
        // Only an explicit `false` switches them off
        ['0', undefined, true],
        ['off', 'no', true],
      ])('QR_CODE_ENABLED=%j and ENABLE_QR_CODES=%j give %s', (primary, alias, expected) => {
        [primary, alias].forEach((value, index) => {
          if (value === undefined) delete process.env[NAMES[index]];
          else process.env[NAMES[index]] = value;
        });

        expect(isQRCodeEnabled()).toBe(expected);
      });
    });
  });
});
