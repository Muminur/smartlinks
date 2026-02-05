import bcrypt from 'bcryptjs';

// Generate unique email for each fixture to avoid conflicts
const generateUniqueEmail = (prefix: string = 'test') => {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).substring(7)}@example.com`;
};

export const createUserFixture = async (overrides = {}) => {
  const hashedPassword = await bcrypt.hash('Test123!@#', 10);

  return {
    email: generateUniqueEmail('user'),
    password: hashedPassword,
    name: 'Test User',
    role: 'user',
    isEmailVerified: true,
    plan: {
      type: 'free',
      startDate: new Date(),
      endDate: null,
    },
    quota: {
      linksCreated: 0,
      linksLimit: 25,
      clicksTracked: 0,
      clicksLimit: 1000,
    },
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
};

export const createAdminFixture = async (overrides = {}) => {
  return createUserFixture({
    email: generateUniqueEmail('admin'),
    name: 'Admin User',
    role: 'admin',
    ...overrides,
  });
};

export const createProUserFixture = async (overrides = {}) => {
  return createUserFixture({
    email: generateUniqueEmail('pro'),
    name: 'Pro User',
    plan: {
      type: 'pro',
      startDate: new Date(),
      endDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    },
    quota: {
      linksCreated: 0,
      linksLimit: 500,
      clicksTracked: 0,
      clicksLimit: 50000,
    },
    ...overrides,
  });
};
