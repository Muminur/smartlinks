import { Types } from 'mongoose';

// Generate unique slug for each fixture to avoid conflicts
const generateUniqueSlug = () => {
  return `test-${Date.now()}-${Math.random().toString(36).substring(7)}`;
};

export const createLinkFixture = (overrides: any = {}) => {
  // Use unique slug if not overridden
  const slug = overrides.slug !== undefined ? overrides.slug : generateUniqueSlug();

  return {
    slug,
    originalUrl: 'https://example.com/long-url',
    shortUrl: `http://localhost:5000/${slug}`,
    userId: new Types.ObjectId(),
    clicks: 0,
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
};

export const createExpiredLinkFixture = (overrides: any = {}) => {
  return createLinkFixture({
    slug: overrides.slug || `expired-${generateUniqueSlug()}`,
    expiresAt: new Date(Date.now() - 1000),
    ...overrides,
  });
};

export const createPasswordProtectedLinkFixture = (overrides: any = {}) => {
  return createLinkFixture({
    slug: overrides.slug || `protected-${generateUniqueSlug()}`,
    password: 'hashedpassword',
    ...overrides,
  });
};
