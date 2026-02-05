import { Types } from 'mongoose';
import Analytics from '../../../src/models/analytics.model';
import Link from '../../../src/models/link.model';
import * as analyticsService from '../../../src/services/analytics.service';
import { CacheService } from '../../../src/services/cache.service';
import { NotFoundError, ValidationError } from '../../../src/utils/errorHandler';

// Create mock Redis client that will be accessible in the module
const mockRedisClient: any = {
  sCard: jest.fn(),
  get: jest.fn(),
  setEx: jest.fn(),
  del: jest.fn(),
  isReady: true,
  isOpen: true,
};

// Mock dependencies
jest.mock('../../../src/models/analytics.model');
jest.mock('../../../src/models/link.model');
jest.mock('../../../src/services/cache.service');
jest.mock('../../../src/config/redis', () => ({
  getRedisClient: jest.fn(() => mockRedisClient),
}));
jest.mock('../../../src/utils/logger');

describe('AnalyticsService', () => {
  const mockUserId = new Types.ObjectId().toString();
  const mockLinkId = new Types.ObjectId().toString();
  const mockLink = {
    _id: new Types.ObjectId(mockLinkId),
    slug: 'test-slug',
    shortUrl: 'http://short.link/test-slug',
    title: 'Test Link',
    userId: new Types.ObjectId(mockUserId),
  };

  beforeEach(() => {
    // Clear all mocks except mockRedis functions
    (Analytics.countDocuments as jest.Mock).mockClear();
    (Analytics.find as jest.Mock).mockClear();
    (Analytics.aggregate as jest.Mock).mockClear();
    (Link.findById as jest.Mock).mockClear();
    (Link.find as jest.Mock).mockClear();
    (CacheService.getCachedAnalytics as jest.Mock).mockClear();
    (CacheService.cacheAnalytics as jest.Mock).mockClear();

    // Reset getRedisClient to return mockRedisClient
    const { getRedisClient } = require('../../../src/config/redis');
    getRedisClient.mockReturnValue(mockRedisClient);
  });

  describe('getAnalyticsByLink', () => {
    it('should return analytics for a link with pagination', async () => {
      const mockAnalytics = [
        {
          _id: new Types.ObjectId(),
          linkId: new Types.ObjectId(mockLinkId),
          timestamp: new Date(),
          ip: 'hashed-ip',
          location: { country: 'US', city: 'New York' },
          device: { type: 'mobile' },
          browser: { name: 'Chrome' },
          os: { name: 'iOS' },
          referrer: { domain: 'google.com', type: 'search' },
          utm: {},
        },
        {
          _id: new Types.ObjectId(),
          linkId: new Types.ObjectId(mockLinkId),
          timestamp: new Date(),
          ip: 'hashed-ip-2',
          location: { country: 'UK', city: 'London' },
          device: { type: 'desktop' },
          browser: { name: 'Firefox' },
          os: { name: 'Windows' },
          referrer: { domain: 'twitter.com', type: 'social' },
          utm: {},
        },
      ];

      (Link.findById as jest.Mock).mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(mockLink),
        }),
      });

      (Analytics.countDocuments as jest.Mock).mockResolvedValue(2);

      (Analytics.find as jest.Mock).mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(mockAnalytics),
      });

      const result = await analyticsService.getAnalyticsByLink(mockLinkId, mockUserId, {
        page: 1,
        limit: 10,
      });

      expect(result).toEqual({
        data: mockAnalytics,
        total: 2,
        page: 1,
        limit: 10,
        totalPages: 1,
      });
      expect(Link.findById).toHaveBeenCalledWith(mockLinkId);
      expect(Analytics.countDocuments).toHaveBeenCalled();
    });

    it('should filter analytics by date range', async () => {
      const startDate = new Date('2024-01-01');
      const endDate = new Date('2024-01-31');

      (Link.findById as jest.Mock).mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(mockLink),
        }),
      });

      (Analytics.countDocuments as jest.Mock).mockResolvedValue(5);

      (Analytics.find as jest.Mock).mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([]),
      });

      await analyticsService.getAnalyticsByLink(mockLinkId, mockUserId, {
        startDate,
        endDate,
      });

      expect(Analytics.find).toHaveBeenCalledWith(
        expect.objectContaining({
          timestamp: { $gte: startDate, $lte: endDate },
        })
      );
    });

    it('should throw NotFoundError if link does not exist', async () => {
      (Link.findById as jest.Mock).mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(null),
        }),
      });

      await expect(
        analyticsService.getAnalyticsByLink(mockLinkId, mockUserId)
      ).rejects.toThrow(NotFoundError);
    });

    it('should throw ValidationError if user does not own the link', async () => {
      const differentUserId = new Types.ObjectId().toString();

      (Link.findById as jest.Mock).mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({
            ...mockLink,
            userId: new Types.ObjectId(differentUserId),
          }),
        }),
      });

      await expect(
        analyticsService.getAnalyticsByLink(mockLinkId, mockUserId)
      ).rejects.toThrow(ValidationError);
    });
  });

  describe('getAnalyticsSummary', () => {
    beforeEach(() => {
      (Link.findById as jest.Mock).mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(mockLink),
        }),
      });
    });

    it('should return cached summary if available', async () => {
      const cachedSummary = {
        totalClicks: 100,
        uniqueVisitors: 75,
        clicksByDate: [],
        topCountries: [],
        topDevices: [],
        topBrowsers: [],
        topOS: [],
        topReferrers: [],
        referrerTypeBreakdown: [],
        dateRange: { startDate: null, endDate: null },
      };

      (CacheService.getCachedAnalytics as jest.Mock).mockResolvedValue(cachedSummary);

      const result = await analyticsService.getAnalyticsSummary(mockLinkId, mockUserId);

      expect(result).toEqual(cachedSummary);
      expect(CacheService.getCachedAnalytics).toHaveBeenCalled();
      expect(Analytics.countDocuments).not.toHaveBeenCalled();
    });

    it('should generate and cache summary if not cached', async () => {
      (CacheService.getCachedAnalytics as jest.Mock).mockResolvedValue(null);
      (Analytics.countDocuments as jest.Mock).mockResolvedValue(100);

      // Mock Redis sCard for unique visitors
      mockRedisClient.sCard.mockResolvedValue(75);

      (Analytics.aggregate as jest.Mock)
        .mockResolvedValueOnce([{ date: '2024-01-01', clicks: 10 }]) // clicksByDate
        .mockResolvedValueOnce([
          { country: 'US', countryCode: 'US', clicks: 50, percentage: 50 },
        ]) // topCountries
        .mockResolvedValueOnce([{ device: 'mobile', clicks: 60, percentage: 60 }]) // topDevices
        .mockResolvedValueOnce([{ browser: 'Chrome', clicks: 70, percentage: 70 }]) // topBrowsers
        .mockResolvedValueOnce([{ os: 'iOS', clicks: 40, percentage: 40 }]) // topOS
        .mockResolvedValueOnce([
          { referrer: 'google.com', type: 'search', clicks: 30, percentage: 30 },
        ]) // topReferrers
        .mockResolvedValueOnce([{ type: 'search', clicks: 30, percentage: 30 }]); // referrerTypeBreakdown

      const result = await analyticsService.getAnalyticsSummary(mockLinkId, mockUserId);

      expect(result.totalClicks).toBe(100);
      expect(result.uniqueVisitors).toBe(75);
      expect(result.topCountries).toHaveLength(1);
      expect(result.topDevices).toHaveLength(1);
      expect(CacheService.cacheAnalytics).toHaveBeenCalled();
    });

    it('should handle date range filters', async () => {
      const startDate = new Date('2024-01-01');
      const endDate = new Date('2024-01-31');

      (CacheService.getCachedAnalytics as jest.Mock).mockResolvedValue(null);
      (Analytics.countDocuments as jest.Mock).mockResolvedValue(50);


      (Analytics.aggregate as jest.Mock).mockResolvedValue([]);

      const result = await analyticsService.getAnalyticsSummary(
        mockLinkId,
        mockUserId,
        startDate,
        endDate
      );

      expect(result.dateRange).toEqual({ startDate, endDate });
    });
  });

  describe('getGeographicStats', () => {
    beforeEach(() => {
      (Link.findById as jest.Mock).mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(mockLink),
        }),
      });
    });

    it('should return geographic stats with country breakdown', async () => {
      (CacheService.getCachedAnalytics as jest.Mock).mockResolvedValue(null);
      (Analytics.countDocuments as jest.Mock).mockResolvedValue(100);

      const mockCountries = [
        {
          country: 'United States',
          countryCode: 'US',
          clicks: 50,
          coordinates: { latitude: 37.0902, longitude: -95.7129 },
          percentage: 50,
        },
        {
          country: 'United Kingdom',
          countryCode: 'GB',
          clicks: 30,
          coordinates: { latitude: 51.5074, longitude: -0.1278 },
          percentage: 30,
        },
      ];

      (Analytics.aggregate as jest.Mock)
        .mockResolvedValueOnce(mockCountries) // clicksByCountry
        .mockResolvedValueOnce([]) // clicksByRegion
        .mockResolvedValueOnce([]); // clicksByCity

      const result = await analyticsService.getGeographicStats(mockLinkId, mockUserId);

      expect(result.totalClicks).toBe(100);
      expect(result.clicksByCountry).toEqual(mockCountries);
      expect(CacheService.cacheAnalytics).toHaveBeenCalled();
    });

    it('should return city breakdown', async () => {
      (CacheService.getCachedAnalytics as jest.Mock).mockResolvedValue(null);
      (Analytics.countDocuments as jest.Mock).mockResolvedValue(100);

      const mockCities = [
        { country: 'US', region: 'NY', city: 'New York', clicks: 25, percentage: 25 },
        { country: 'US', region: 'CA', city: 'Los Angeles', clicks: 20, percentage: 20 },
      ];

      (Analytics.aggregate as jest.Mock)
        .mockResolvedValueOnce([]) // clicksByCountry
        .mockResolvedValueOnce([]) // clicksByRegion
        .mockResolvedValueOnce(mockCities); // clicksByCity

      const result = await analyticsService.getGeographicStats(mockLinkId, mockUserId);

      expect(result.clicksByCity).toEqual(mockCities);
    });
  });

  describe('getDeviceStats', () => {
    beforeEach(() => {
      (Link.findById as jest.Mock).mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(mockLink),
        }),
      });
    });

    it('should return device type breakdown', async () => {
      (CacheService.getCachedAnalytics as jest.Mock).mockResolvedValue(null);
      (Analytics.countDocuments as jest.Mock).mockResolvedValue(100);

      const mockDeviceTypes = [
        { deviceType: 'mobile', clicks: 60, percentage: 60 },
        { deviceType: 'desktop', clicks: 35, percentage: 35 },
        { deviceType: 'tablet', clicks: 5, percentage: 5 },
      ];

      (Analytics.aggregate as jest.Mock)
        .mockResolvedValueOnce(mockDeviceTypes) // deviceTypeBreakdown
        .mockResolvedValueOnce([]) // topDeviceBrands
        .mockResolvedValueOnce([]) // topDeviceModels
        .mockResolvedValueOnce([]) // osDistribution
        .mockResolvedValueOnce([]); // browserDistribution

      const result = await analyticsService.getDeviceStats(mockLinkId, mockUserId);

      expect(result.deviceTypeBreakdown).toEqual(mockDeviceTypes);
    });

    it('should return OS breakdown', async () => {
      (CacheService.getCachedAnalytics as jest.Mock).mockResolvedValue(null);
      (Analytics.countDocuments as jest.Mock).mockResolvedValue(100);

      const mockOSDistribution = [
        { os: 'iOS', clicks: 40, percentage: 40 },
        { os: 'Android', clicks: 35, percentage: 35 },
        { os: 'Windows', clicks: 20, percentage: 20 },
        { os: 'macOS', clicks: 5, percentage: 5 },
      ];

      (Analytics.aggregate as jest.Mock)
        .mockResolvedValueOnce([]) // deviceTypeBreakdown
        .mockResolvedValueOnce([]) // topDeviceBrands
        .mockResolvedValueOnce([]) // topDeviceModels
        .mockResolvedValueOnce(mockOSDistribution) // osDistribution
        .mockResolvedValueOnce([]); // browserDistribution

      const result = await analyticsService.getDeviceStats(mockLinkId, mockUserId);

      expect(result.osDistribution).toEqual(mockOSDistribution);
    });

    it('should return browser breakdown', async () => {
      (CacheService.getCachedAnalytics as jest.Mock).mockResolvedValue(null);
      (Analytics.countDocuments as jest.Mock).mockResolvedValue(100);

      const mockBrowserDistribution = [
        { browser: 'Chrome', clicks: 50, percentage: 50 },
        { browser: 'Safari', clicks: 30, percentage: 30 },
        { browser: 'Firefox', clicks: 15, percentage: 15 },
        { browser: 'Edge', clicks: 5, percentage: 5 },
      ];

      (Analytics.aggregate as jest.Mock)
        .mockResolvedValueOnce([]) // deviceTypeBreakdown
        .mockResolvedValueOnce([]) // topDeviceBrands
        .mockResolvedValueOnce([]) // topDeviceModels
        .mockResolvedValueOnce([]) // osDistribution
        .mockResolvedValueOnce(mockBrowserDistribution); // browserDistribution

      const result = await analyticsService.getDeviceStats(mockLinkId, mockUserId);

      expect(result.browserDistribution).toEqual(mockBrowserDistribution);
    });
  });

  describe('getReferrerStats', () => {
    beforeEach(() => {
      (Link.findById as jest.Mock).mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(mockLink),
        }),
      });
    });

    it('should return referrer breakdown', async () => {
      (CacheService.getCachedAnalytics as jest.Mock).mockResolvedValue(null);
      (Analytics.countDocuments as jest.Mock).mockResolvedValue(100);

      const mockReferrers = [
        { domain: 'google.com', type: 'search', clicks: 40, percentage: 40 },
        { domain: 'facebook.com', type: 'social', clicks: 30, percentage: 30 },
        { domain: 'twitter.com', type: 'social', clicks: 20, percentage: 20 },
      ];

      (Analytics.aggregate as jest.Mock)
        .mockResolvedValueOnce(mockReferrers) // topReferrers
        .mockResolvedValueOnce([]) // referrerTypeBreakdown
        .mockResolvedValueOnce([]); // utmCampaigns

      const result = await analyticsService.getReferrerStats(mockLinkId, mockUserId);

      expect(result.topReferrers).toEqual(mockReferrers);
    });

    it('should categorize referrer types', async () => {
      (CacheService.getCachedAnalytics as jest.Mock).mockResolvedValue(null);
      (Analytics.countDocuments as jest.Mock).mockResolvedValue(100);

      const mockReferrerTypes = [
        { type: 'search', clicks: 40, percentage: 40 },
        { type: 'social', clicks: 50, percentage: 50 },
        { type: 'direct', clicks: 10, percentage: 10 },
      ];

      (Analytics.aggregate as jest.Mock)
        .mockResolvedValueOnce([]) // topReferrers
        .mockResolvedValueOnce(mockReferrerTypes) // referrerTypeBreakdown
        .mockResolvedValueOnce([]); // utmCampaigns

      const result = await analyticsService.getReferrerStats(mockLinkId, mockUserId);

      expect(result.referrerTypeBreakdown).toEqual(mockReferrerTypes);
    });

    it('should track UTM parameters', async () => {
      (CacheService.getCachedAnalytics as jest.Mock).mockResolvedValue(null);
      (Analytics.countDocuments as jest.Mock).mockResolvedValue(100);

      const mockUTMCampaigns = [
        {
          campaign: 'summer-sale',
          source: 'newsletter',
          medium: 'email',
          clicks: 25,
          percentage: 25,
        },
        {
          campaign: 'black-friday',
          source: 'facebook',
          medium: 'social',
          clicks: 35,
          percentage: 35,
        },
      ];

      (Analytics.aggregate as jest.Mock)
        .mockResolvedValueOnce([]) // topReferrers
        .mockResolvedValueOnce([]) // referrerTypeBreakdown
        .mockResolvedValueOnce(mockUTMCampaigns); // utmCampaigns

      const result = await analyticsService.getReferrerStats(mockLinkId, mockUserId);

      expect(result.utmCampaigns).toEqual(mockUTMCampaigns);
    });
  });

  describe('getTimelineStats', () => {
    beforeEach(() => {
      (Link.findById as jest.Mock).mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(mockLink),
        }),
      });
    });

    it('should aggregate by day', async () => {
      (CacheService.getCachedAnalytics as jest.Mock).mockResolvedValue(null);

      const mockTimeline = [
        { period: '2024-01-01', clicks: 10 },
        { period: '2024-01-02', clicks: 15 },
        { period: '2024-01-03', clicks: 20 },
      ];

      (Analytics.aggregate as jest.Mock).mockResolvedValue(mockTimeline);

      const result = await analyticsService.getTimelineStats(mockLinkId, mockUserId, 'day');

      expect(result).toEqual(mockTimeline);
      expect(Analytics.aggregate).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ $match: expect.any(Object) }),
          expect.objectContaining({
            $group: expect.objectContaining({
              _id: expect.objectContaining({ $dateToString: expect.any(Object) }),
            }),
          }),
        ])
      );
    });

    it('should aggregate by week', async () => {
      (CacheService.getCachedAnalytics as jest.Mock).mockResolvedValue(null);

      const mockTimeline = [
        { period: '2024-W01', clicks: 50 },
        { period: '2024-W02', clicks: 75 },
      ];

      (Analytics.aggregate as jest.Mock).mockResolvedValue(mockTimeline);

      const result = await analyticsService.getTimelineStats(mockLinkId, mockUserId, 'week');

      expect(result).toEqual(mockTimeline);
    });

    it('should aggregate by month', async () => {
      (CacheService.getCachedAnalytics as jest.Mock).mockResolvedValue(null);

      const mockTimeline = [
        { period: '2024-01', clicks: 300 },
        { period: '2024-02', clicks: 350 },
      ];

      (Analytics.aggregate as jest.Mock).mockResolvedValue(mockTimeline);

      const result = await analyticsService.getTimelineStats(mockLinkId, mockUserId, 'month');

      expect(result).toEqual(mockTimeline);
    });
  });

  describe('getUserAnalytics', () => {
    it('should return cached user analytics if available', async () => {
      const cachedAnalytics = {
        totalClicks: 500,
        uniqueVisitors: 350,
        totalLinks: 10,
        topLinks: [],
        geoDistribution: [],
        deviceStats: [],
        browserStats: [],
      };

      (CacheService.getCachedAnalytics as jest.Mock).mockResolvedValue(cachedAnalytics);

      const result = await analyticsService.getUserAnalytics(mockUserId);

      expect(result).toEqual(cachedAnalytics);
      expect(CacheService.getCachedAnalytics).toHaveBeenCalled();
    });

    it('should aggregate analytics across all user links', async () => {
      (CacheService.getCachedAnalytics as jest.Mock).mockResolvedValue(null);
      (Analytics.countDocuments as jest.Mock).mockResolvedValue(500);

      const mockUserLinks = [
        { _id: new Types.ObjectId() },
        { _id: new Types.ObjectId() },
        { _id: new Types.ObjectId() },
      ];

      (Link.find as jest.Mock).mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(mockUserLinks),
        }),
      });


      (Analytics.aggregate as jest.Mock)
        .mockResolvedValueOnce([]) // topLinks
        .mockResolvedValueOnce([]) // geoDistribution
        .mockResolvedValueOnce([]) // deviceStats
        .mockResolvedValueOnce([]); // browserStats

      const result = await analyticsService.getUserAnalytics(mockUserId);

      expect(result.totalClicks).toBe(500);
      expect(result.totalLinks).toBe(3);
    });
  });

  describe('compareLinks', () => {
    it('should compare performance of multiple links', async () => {
      const linkIds = [
        new Types.ObjectId().toString(),
        new Types.ObjectId().toString(),
      ];

      const mockLinks = linkIds.map((id) => ({
        _id: new Types.ObjectId(id),
        userId: new Types.ObjectId(mockUserId),
        slug: `slug-${id}`,
        shortUrl: `http://short.link/slug-${id}`,
        title: `Link ${id}`,
      }));

      (Link.find as jest.Mock).mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(mockLinks),
        }),
      });

      (CacheService.getCachedAnalytics as jest.Mock).mockResolvedValue(null);

      const mockComparison = mockLinks.map((link, idx) => ({
        linkId: link._id.toString(),
        slug: link.slug,
        shortUrl: link.shortUrl,
        title: link.title,
        clicks: (idx + 1) * 50,
        uniqueCountries: idx + 2,
        deviceTypes: ['mobile', 'desktop'],
      }));

      (Analytics.aggregate as jest.Mock).mockResolvedValue(mockComparison);

      // Mock Redis sCard for unique visitors
      mockRedisClient.sCard.mockResolvedValue(10);

      const result = await analyticsService.compareLinks(linkIds, mockUserId);

      expect(result.comparison).toHaveLength(2);
      expect(Link.find).toHaveBeenCalledWith({
        _id: { $in: expect.any(Array) },
      });
    });

    it('should throw error if one or more links not found', async () => {
      const linkIds = [new Types.ObjectId().toString(), new Types.ObjectId().toString()];

      (Link.find as jest.Mock).mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue([mockLink]), // Only 1 link found
        }),
      });

      await expect(
        analyticsService.compareLinks(linkIds, mockUserId)
      ).rejects.toThrow(NotFoundError);
    });
  });

  describe('exportAnalyticsJSON', () => {
    it('should export analytics to JSON format', async () => {
      (Link.findById as jest.Mock).mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(mockLink),
        }),
      });

      const mockAnalytics = [
        { timestamp: new Date(), clicks: 10 },
        { timestamp: new Date(), clicks: 20 },
      ];

      (Analytics.countDocuments as jest.Mock).mockResolvedValue(2);
      (Analytics.find as jest.Mock).mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(mockAnalytics),
      });

      const mockRes = {
        setHeader: jest.fn(),
        send: jest.fn(),
      };

      // Mock the dynamic import
      jest.mock(
        '../../../src/utils/exportUtils',
        () => ({
          exportAnalyticsToJSON: jest.fn(() => JSON.stringify(mockAnalytics)),
        }),
        { virtual: true }
      );

      await analyticsService.exportAnalyticsJSON(
        mockLinkId,
        mockUserId,
        mockRes as any
      );

      expect(mockRes.setHeader).toHaveBeenCalledWith('Content-Type', 'application/json');
      expect(mockRes.setHeader).toHaveBeenCalledWith(
        'Content-Disposition',
        expect.stringContaining('analytics-')
      );
    });

    it('should handle large datasets', async () => {
      (Link.findById as jest.Mock).mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(mockLink),
        }),
      });

      (Analytics.countDocuments as jest.Mock).mockResolvedValue(50000);

      const mockFind = {
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([]),
      };

      (Analytics.find as jest.Mock).mockReturnValue(mockFind);

      const mockRes = {
        setHeader: jest.fn(),
        send: jest.fn(),
      };

      await analyticsService.exportAnalyticsJSON(
        mockLinkId,
        mockUserId,
        mockRes as any
      );

      // Should limit to 10000 records
      expect(mockFind.limit).toHaveBeenCalledWith(10000);
    });
  });
});
