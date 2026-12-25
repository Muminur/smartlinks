import {
  generateUniqueSlug,
  isValidCustomSlug,
  isReservedSlug,
  isSlugAvailable,
  generateSlugSuggestion,
} from '../../../src/utils/slugGenerator';
import Link from '../../../src/models/link.model';
import { logger } from '../../../src/utils/logger';

// Mock the Link model
jest.mock('../../../src/models/link.model');

// Mock logger
jest.mock('../../../src/utils/logger', () => ({
  logger: {
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

describe('SlugGenerator', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('generateUniqueSlug', () => {
    it('should generate 6-character slug by default', async () => {
      // Mock Link.findOne to return null (no collision)
      (Link.findOne as jest.Mock).mockResolvedValue(null);

      const slug = await generateUniqueSlug();

      expect(slug).toHaveLength(6);
      expect(Link.findOne).toHaveBeenCalledWith({ slug });
    });

    it('should generate slugs exactly as they are stored: lowercase', async () => {
      // The model lowercases slugs, so a mixed-case slug made the short URL shown
      // to the user differ from the stored slug
      (Link.findOne as jest.Mock).mockResolvedValue(null);

      for (let i = 0; i < 200; i++) {
        const slug = await generateUniqueSlug();
        expect(slug).toBe(slug.toLowerCase());
        expect(slug).toMatch(/^[a-z2-9]{6}$/);
      }
    });

    it('should generate custom length slug', async () => {
      (Link.findOne as jest.Mock).mockResolvedValue(null);

      const slug = await generateUniqueSlug(10);

      expect(slug).toHaveLength(10);
      expect(Link.findOne).toHaveBeenCalledWith({ slug });
    });

    it('should use URL-safe characters only', async () => {
      (Link.findOne as jest.Mock).mockResolvedValue(null);

      const slug = await generateUniqueSlug();

      // Should only contain alphanumeric characters (no special chars)
      expect(slug).toMatch(/^[a-zA-Z0-9]+$/);
    });

    it('should not contain confusing characters (0, O, 1, l, I)', async () => {
      (Link.findOne as jest.Mock).mockResolvedValue(null);

      // Generate multiple slugs to test
      for (let i = 0; i < 50; i++) {
        const slug = await generateUniqueSlug();

        // Should not contain confusing characters
        expect(slug).not.toMatch(/[0OlI1]/);
      }
    });

    it('should retry on collision and eventually succeed', async () => {
      const collisionSlug = 'abc123';

      // First call returns collision, second call returns null (available)
      (Link.findOne as jest.Mock)
        .mockResolvedValueOnce({ slug: collisionSlug }) // collision
        .mockResolvedValueOnce(null); // available

      const slug = await generateUniqueSlug();

      expect(slug).toBeTruthy();
      expect(Link.findOne).toHaveBeenCalledTimes(2);
      expect(logger.warn).toHaveBeenCalled();
    });

    it('should throw error after max retries', async () => {
      // Mock all attempts to return collision
      (Link.findOne as jest.Mock).mockResolvedValue({ slug: 'exists' });

      await expect(generateUniqueSlug()).rejects.toThrow(
        'Unable to generate unique slug. Please try again.'
      );

      // Should have tried 5 times (MAX_RETRIES)
      expect(Link.findOne).toHaveBeenCalledTimes(5);
      expect(logger.error).not.toHaveBeenCalled();
    });

    it('should throw error on database error', async () => {
      (Link.findOne as jest.Mock).mockRejectedValue(new Error('DB connection failed'));

      await expect(generateUniqueSlug()).rejects.toThrow(
        'Database error while generating slug'
      );

      expect(logger.error).not.toHaveBeenCalled();
    });
  });

  describe('isValidCustomSlug', () => {
    it('should accept valid alphanumeric slugs', () => {
      expect(isValidCustomSlug('abc123')).toBe(true);
      expect(isValidCustomSlug('mylink')).toBe(true);
      expect(isValidCustomSlug('test-slug')).toBe(true);
      expect(isValidCustomSlug('my-custom-link-123')).toBe(true);
    });

    it('should accept hyphens in slugs', () => {
      expect(isValidCustomSlug('my-slug')).toBe(true);
      expect(isValidCustomSlug('test-link-123')).toBe(true);
    });

    it('should reject slugs with uppercase letters', () => {
      expect(isValidCustomSlug('MySlug')).toBe(false);
      expect(isValidCustomSlug('TEST')).toBe(false);
    });

    it('should reject too short slugs (<3 chars)', () => {
      expect(isValidCustomSlug('ab')).toBe(false);
      expect(isValidCustomSlug('a')).toBe(false);
      expect(isValidCustomSlug('')).toBe(false);
    });

    it('should reject too long slugs (>50 chars)', () => {
      const longSlug = 'a'.repeat(51);
      expect(isValidCustomSlug(longSlug)).toBe(false);
    });

    it('should accept slugs at boundary lengths', () => {
      expect(isValidCustomSlug('abc')).toBe(true); // exactly 3 chars
      expect(isValidCustomSlug('a'.repeat(50))).toBe(true); // exactly 50 chars
    });

    it('should reject special characters', () => {
      expect(isValidCustomSlug('my_slug')).toBe(false); // underscore
      expect(isValidCustomSlug('my.slug')).toBe(false); // period
      expect(isValidCustomSlug('my slug')).toBe(false); // space
      expect(isValidCustomSlug('my@slug')).toBe(false); // @
      expect(isValidCustomSlug('my#slug')).toBe(false); // #
    });

    it('should reject slugs starting with hyphen', () => {
      expect(isValidCustomSlug('-myslug')).toBe(false);
    });

    it('should reject slugs ending with hyphen', () => {
      expect(isValidCustomSlug('myslug-')).toBe(false);
    });

    it('should reject slugs with consecutive hyphens', () => {
      expect(isValidCustomSlug('my--slug')).toBe(false);
      expect(isValidCustomSlug('test---link')).toBe(false);
    });
  });

  describe('isReservedSlug', () => {
    it.each([
      'forgot-password',
      'reset-password',
      'verify-email',
      'offline',
      'cookies',
      'icon',
      'apple-icon',
      'opengraph-image',
      'manifest',
      'sw',
      '_next',
    ])('should reserve the frontend path %s', (slug) => {
      expect(isReservedSlug(slug)).toBe(true);
      expect(isReservedSlug(slug.toUpperCase())).toBe(true);
    });

    it('should detect reserved system routes', () => {
      expect(isReservedSlug('api')).toBe(true);
      expect(isReservedSlug('admin')).toBe(true);
      expect(isReservedSlug('dashboard')).toBe(true);
      expect(isReservedSlug('auth')).toBe(true);
    });

    it('should detect reserved auth routes', () => {
      expect(isReservedSlug('login')).toBe(true);
      expect(isReservedSlug('register')).toBe(true);
      expect(isReservedSlug('logout')).toBe(true);
      expect(isReservedSlug('signup')).toBe(true);
    });

    it('should detect reserved common words', () => {
      expect(isReservedSlug('help')).toBe(true);
      expect(isReservedSlug('support')).toBe(true);
      expect(isReservedSlug('about')).toBe(true);
      expect(isReservedSlug('terms')).toBe(true);
      expect(isReservedSlug('privacy')).toBe(true);
    });

    it('should be case insensitive', () => {
      expect(isReservedSlug('API')).toBe(true);
      expect(isReservedSlug('Admin')).toBe(true);
      expect(isReservedSlug('DASHBOARD')).toBe(true);
    });

    it('should return false for available slugs', () => {
      expect(isReservedSlug('mylink')).toBe(false);
      expect(isReservedSlug('custom123')).toBe(false);
      expect(isReservedSlug('test-slug')).toBe(false);
    });
  });

  describe('isSlugAvailable', () => {
    it('should return true if slug is available', async () => {
      (Link.findOne as jest.Mock).mockResolvedValue(null);

      const available = await isSlugAvailable('myslug');

      expect(available).toBe(true);
      expect(Link.findOne).toHaveBeenCalledWith({ slug: 'myslug' });
    });

    it('should return false if slug is taken', async () => {
      (Link.findOne as jest.Mock).mockResolvedValue({ slug: 'taken' });

      const available = await isSlugAvailable('taken');

      expect(available).toBe(false);
    });

    it('should be case insensitive', async () => {
      (Link.findOne as jest.Mock).mockResolvedValue(null);

      await isSlugAvailable('MySlug');

      expect(Link.findOne).toHaveBeenCalledWith({ slug: 'myslug' });
    });

    it('should throw error on database error', async () => {
      (Link.findOne as jest.Mock).mockRejectedValue(new Error('DB error'));

      await expect(isSlugAvailable('test')).rejects.toThrow(
        'Database error while checking slug availability'
      );

      expect(logger.error).not.toHaveBeenCalled();
    });
  });

  describe('generateSlugSuggestion', () => {
    it('should generate slug from simple text', () => {
      const slug = generateSlugSuggestion('My Blog Post');
      expect(slug).toBe('my-blog-post');
    });

    it('should extract pathname from URL', () => {
      const slug = generateSlugSuggestion('https://example.com/blog/my-article');
      expect(slug).toBe('blog-my-article');
    });

    it('should use hostname if pathname is root', () => {
      const slug = generateSlugSuggestion('https://example.com/');
      expect(slug).toBe('example-com');
    });

    it('should remove special characters', () => {
      const slug = generateSlugSuggestion('My Article! @2024 #awesome');
      expect(slug).toBe('my-article-2024-awesome');
    });

    it('should remove leading and trailing hyphens', () => {
      const slug = generateSlugSuggestion('---test---');
      expect(slug).toBe('test');
    });

    it('should replace multiple hyphens with single hyphen', () => {
      const slug = generateSlugSuggestion('test---multiple---hyphens');
      expect(slug).toBe('test-multiple-hyphens');
    });

    it('should limit slug length to 50 characters', () => {
      const longText = 'a'.repeat(100);
      const slug = generateSlugSuggestion(longText);
      expect(slug.length).toBeLessThanOrEqual(50);
    });

    it('should generate random slug for empty or too short input', () => {
      const slug1 = generateSlugSuggestion('');
      const slug2 = generateSlugSuggestion('ab');
      const slug3 = generateSlugSuggestion('!!!');

      expect(slug1).toHaveLength(6);
      expect(slug2).toHaveLength(6);
      expect(slug3).toHaveLength(6);
    });

    it('should handle URLs with query parameters', () => {
      const slug = generateSlugSuggestion('https://example.com/search?q=test&page=1');
      expect(slug).toMatch(/^search/);
    });

    it('should convert to lowercase', () => {
      const slug = generateSlugSuggestion('MY UPPERCASE SLUG');
      expect(slug).toBe('my-uppercase-slug');
    });
  });
});
