import mongoose from 'mongoose';
import User, { IUserDocument } from '../../src/models/user.model';
import Link, { ILinkDocument } from '../../src/models/link.model';
import { createUserFixture, createAdminFixture, createProUserFixture } from '../fixtures/users.fixture';
import { createLinkFixture } from '../fixtures/links.fixture';

export const clearDatabase = async () => {
  const collections = mongoose.connection.collections;
  const promises = [];
  for (const key in collections) {
    promises.push(collections[key].deleteMany({}));
  }
  await Promise.all(promises);
};

export const seedUser = async (overrides = {}): Promise<IUserDocument> => {
  const userData = await createUserFixture(overrides);
  const user = new User(userData);
  await user.save();
  return user;
};

export const seedAdmin = async (overrides = {}): Promise<IUserDocument> => {
  const userData = await createAdminFixture(overrides);
  const user = new User(userData);
  await user.save();
  return user;
};

export const seedProUser = async (overrides = {}): Promise<IUserDocument> => {
  const userData = await createProUserFixture(overrides);
  const user = new User(userData);
  await user.save();
  return user;
};

export const seedLink = async (userId: mongoose.Types.ObjectId, overrides = {}): Promise<ILinkDocument> => {
  const linkData = createLinkFixture({ userId, ...overrides });
  const link = new Link(linkData);
  await link.save();
  return link;
};

export const seedLinks = async (userId: mongoose.Types.ObjectId, count: number): Promise<ILinkDocument[]> => {
  const links = [];
  for (let i = 0; i < count; i++) {
    const link = await seedLink(userId, { slug: `test${i}` });
    links.push(link);
  }
  return links;
};
