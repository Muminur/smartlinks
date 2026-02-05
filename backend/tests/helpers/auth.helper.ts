import jwt from 'jsonwebtoken';
import { Types } from 'mongoose';

const JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

export const generateTestToken = (userId: string | Types.ObjectId, role = 'user') => {
  return jwt.sign(
    {
      userId: userId.toString(),
      role,
      email: 'test@example.com',
    },
    JWT_SECRET,
    { expiresIn: '1h' }
  );
};

export const generateExpiredToken = (userId: string | Types.ObjectId) => {
  return jwt.sign(
    { userId: userId.toString(), role: 'user' },
    JWT_SECRET,
    { expiresIn: '-1h' }
  );
};

export const generateAdminToken = (userId: string | Types.ObjectId) => {
  return generateTestToken(userId, 'admin');
};
