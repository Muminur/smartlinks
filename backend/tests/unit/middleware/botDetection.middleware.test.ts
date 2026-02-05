import { Request, Response, NextFunction } from 'express';
import {
  isBot,
  detectBot,
  handleBot,
  isTrustedBot,
  isMaliciousBot,
  blockMaliciousBots,
  advancedBotDetection,
  getBotInfo,
} from '../../../src/middleware/botDetection.middleware';

jest.mock('../../../src/utils/logger');

const mockRequest = (overrides: Partial<Request> = {}): Request => {
  return {
    headers: {},
    path: '/test',
    ip: '127.0.0.1',
    ...overrides,
  } as Request;
};

const mockResponse = (): Response => {
  const res = {} as Response;
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
};

const mockNext = jest.fn() as NextFunction;

describe('Bot Detection Middleware', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('isBot', () => {
    it('should detect Googlebot', () => {
      expect(isBot('Mozilla/5.0 (compatible; Googlebot/2.1)')).toBe(true);
    });

    it('should detect Bingbot', () => {
      expect(isBot('Mozilla/5.0 (compatible; bingbot/2.0)')).toBe(true);
    });

    it('should detect social media crawlers', () => {
      expect(isBot('facebookexternalhit/1.1')).toBe(true);
      expect(isBot('Twitterbot/1.0')).toBe(true);
      expect(isBot('LinkedInBot/1.0')).toBe(true);
    });

    it('should not mark regular browsers as bots', () => {
      expect(isBot('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36')).toBe(false);
      expect(isBot('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe(false);
    });

    it('should handle missing User-Agent', () => {
      expect(isBot('')).toBe(false);
    });

    it('should detect SEO tools', () => {
      expect(isBot('AhrefsBot/7.0')).toBe(true);
      expect(isBot('SemrushBot/7~bl')).toBe(true);
    });

    it('should detect headless browsers', () => {
      expect(isBot('HeadlessChrome/90.0')).toBe(true);
      expect(isBot('PhantomJS/2.1')).toBe(true);
    });

    it('should detect AI crawlers', () => {
      expect(isBot('GPTBot/1.0')).toBe(true);
      expect(isBot('Claude-Web/1.0')).toBe(true);
      expect(isBot('ChatGPT-User/1.0')).toBe(true);
    });

    it('should be case insensitive', () => {
      expect(isBot('GOOGLEBOT/2.1')).toBe(true);
      expect(isBot('BingBot/2.0')).toBe(true);
    });
  });

  describe('detectBot middleware', () => {
    it('should mark bot requests', () => {
      const req = mockRequest({
        headers: { 'user-agent': 'Googlebot/2.1' },
      });
      const res = mockResponse();

      detectBot(req, res, mockNext);

      expect((req as any).isBot).toBe(true);
      expect(mockNext).toHaveBeenCalledWith();
    });

    it('should not mark regular browsers', () => {
      const req = mockRequest({
        headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
      });
      const res = mockResponse();

      detectBot(req, res, mockNext);

      expect((req as any).isBot).toBe(false);
      expect(mockNext).toHaveBeenCalledWith();
    });

    it('should handle missing user-agent header', () => {
      const req = mockRequest({
        headers: {},
      });
      const res = mockResponse();

      detectBot(req, res, mockNext);

      expect((req as any).isBot).toBe(false);
      expect(mockNext).toHaveBeenCalledWith();
    });
  });

  describe('handleBot middleware', () => {
    it('should skip analytics for bot requests', () => {
      const req = mockRequest();
      (req as any).isBot = true;
      const res = mockResponse();

      handleBot(req, res, mockNext);

      expect((req as any).skipAnalytics).toBe(true);
      expect(mockNext).toHaveBeenCalledWith();
    });

    it('should not skip analytics for regular users', () => {
      const req = mockRequest();
      (req as any).isBot = false;
      const res = mockResponse();

      handleBot(req, res, mockNext);

      expect((req as any).skipAnalytics).toBeUndefined();
      expect(mockNext).toHaveBeenCalledWith();
    });
  });

  describe('isTrustedBot', () => {
    it('should identify trusted search engine bots', () => {
      expect(isTrustedBot('Googlebot/2.1')).toBe(true);
      expect(isTrustedBot('bingbot/2.0')).toBe(true);
      expect(isTrustedBot('DuckDuckBot/1.0')).toBe(true);
    });

    it('should identify trusted social media bots', () => {
      expect(isTrustedBot('facebookexternalhit/1.1')).toBe(true);
      expect(isTrustedBot('Twitterbot/1.0')).toBe(true);
      expect(isTrustedBot('WhatsApp/2.0')).toBe(true);
    });

    it('should not mark untrusted bots as trusted', () => {
      expect(isTrustedBot('AhrefsBot/7.0')).toBe(false);
      expect(isTrustedBot('SemrushBot/7~bl')).toBe(false);
    });

    it('should handle missing User-Agent', () => {
      expect(isTrustedBot('')).toBe(false);
    });
  });

  describe('isMaliciousBot', () => {
    it('should detect security scanners', () => {
      expect(isMaliciousBot('masscan/1.0')).toBe(true);
      expect(isMaliciousBot('nmap/7.80')).toBe(true);
      expect(isMaliciousBot('Nuclei/2.5')).toBe(true);
    });

    it('should detect vulnerability scanners', () => {
      expect(isMaliciousBot('Acunetix/1.0')).toBe(true);
      expect(isMaliciousBot('Nessus/8.0')).toBe(true);
      expect(isMaliciousBot('sqlmap/1.4')).toBe(true);
    });

    it('should not mark legitimate bots as malicious', () => {
      expect(isMaliciousBot('Googlebot/2.1')).toBe(false);
      expect(isMaliciousBot('facebookexternalhit/1.1')).toBe(false);
    });

    it('should handle missing User-Agent', () => {
      expect(isMaliciousBot('')).toBe(false);
    });
  });

  describe('blockMaliciousBots middleware', () => {
    it('should block malicious bots', () => {
      const req = mockRequest({
        headers: { 'user-agent': 'masscan/1.0' },
      });
      const res = mockResponse();

      blockMaliciousBots(req, res, mockNext);

      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: {
          code: 'FORBIDDEN',
          message: 'Access denied',
        },
      });
      expect(mockNext).not.toHaveBeenCalled();
    });

    it('should allow legitimate traffic', () => {
      const req = mockRequest({
        headers: { 'user-agent': 'Mozilla/5.0' },
      });
      const res = mockResponse();

      blockMaliciousBots(req, res, mockNext);

      expect(res.status).not.toHaveBeenCalled();
      expect(mockNext).toHaveBeenCalledWith();
    });

    it('should allow trusted bots', () => {
      const req = mockRequest({
        headers: { 'user-agent': 'Googlebot/2.1' },
      });
      const res = mockResponse();

      blockMaliciousBots(req, res, mockNext);

      expect(res.status).not.toHaveBeenCalled();
      expect(mockNext).toHaveBeenCalledWith();
    });
  });

  describe('advancedBotDetection', () => {
    it('should detect bots with high confidence', () => {
      const req = mockRequest({
        headers: { 'user-agent': 'Googlebot/2.1' },
      });

      const result = advancedBotDetection(req);

      expect(result.isBot).toBe(true);
      expect(result.confidence).toBeGreaterThanOrEqual(50);
      expect(result.reasons).toContain('Bot pattern in User-Agent');
    });

    it('should detect missing browser headers', () => {
      const req = mockRequest({
        headers: { 'user-agent': 'curl/7.64.1' },
      });

      const result = advancedBotDetection(req);

      expect(result.reasons).toContain('Missing Accept header');
      expect(result.reasons).toContain('Missing Accept-Language header');
    });

    it('should detect headless browsers', () => {
      const req = mockRequest({
        headers: {
          'user-agent': 'Mozilla/5.0 HeadlessChrome/90.0',
          accept: '*/*',
        },
      });

      const result = advancedBotDetection(req);

      expect(result.reasons).toContain('Headless browser detected');
      expect(result.confidence).toBeGreaterThan(50);
    });

    it('should detect automation tools', () => {
      const req = mockRequest({
        headers: {
          'user-agent': 'Mozilla/5.0',
          webdriver: 'true',
        },
      });

      const result = advancedBotDetection(req);

      expect(result.reasons).toContain('Automation tool detected');
    });

    it('should not flag normal browsers as bots', () => {
      const req = mockRequest({
        headers: {
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          accept: 'text/html,application/xhtml+xml',
          'accept-language': 'en-US,en;q=0.9',
        },
      });

      const result = advancedBotDetection(req);

      expect(result.isBot).toBe(false);
      expect(result.confidence).toBeLessThan(50);
    });

    it('should cap confidence at 100', () => {
      const req = mockRequest({
        headers: {
          'user-agent': 'Googlebot/2.1',
          selenium: 'true',
          puppeteer: 'true',
        },
      });

      const result = advancedBotDetection(req);

      expect(result.confidence).toBeLessThanOrEqual(100);
    });
  });

  describe('getBotInfo', () => {
    it('should classify search engine bots', () => {
      expect(getBotInfo('Googlebot/2.1')).toEqual({
        type: 'search',
        name: 'Googlebot',
      });
      expect(getBotInfo('bingbot/2.0')).toEqual({
        type: 'search',
        name: 'Bingbot',
      });
    });

    it('should classify social media bots', () => {
      expect(getBotInfo('facebookexternalhit/1.1')).toEqual({
        type: 'social',
        name: 'Facebook',
      });
      expect(getBotInfo('Twitterbot/1.0')).toEqual({
        type: 'social',
        name: 'Twitter',
      });
    });

    it('should classify SEO tools', () => {
      expect(getBotInfo('AhrefsBot/7.0')).toEqual({
        type: 'seo',
        name: 'Ahrefs',
      });
      expect(getBotInfo('SemrushBot/7~bl')).toEqual({
        type: 'seo',
        name: 'SEMrush',
      });
    });

    it('should classify monitoring tools', () => {
      expect(getBotInfo('UptimeRobot/2.0')).toEqual({
        type: 'monitor',
        name: 'UptimeRobot',
      });
      expect(getBotInfo('Pingdom.com_bot/1.4')).toEqual({
        type: 'monitor',
        name: 'Pingdom',
      });
    });

    it('should classify security scanners', () => {
      expect(getBotInfo('masscan/1.0')).toEqual({
        type: 'security',
        name: 'Security Scanner',
      });
      expect(getBotInfo('nmap/7.80')).toEqual({
        type: 'security',
        name: 'Security Scanner',
      });
    });

    it('should return unknown for unrecognized bots', () => {
      expect(getBotInfo('CustomBot/1.0')).toEqual({
        type: 'unknown',
        name: 'Unknown Bot',
      });
    });
  });
});
