import User from '../../src/models/user.model';
import { readAdminInput, seedAdmin } from '../../src/scripts/seedAdmin';
import { ConflictError, ValidationError } from '../../src/utils/errorHandler';

const input = { email: 'first-admin@seed-test.com', password: 'Str0ngPassw0rd', name: 'First Admin' };

describe('seedAdmin', () => {
  const clear = () => User.deleteMany({ email: /@seed-test\.com$/ });
  const load = () => User.findOne({ email: input.email }).select('+password');

  beforeEach(clear);
  afterAll(clear);

  it('should create a verified super admin with a hashed password', async () => {
    expect((await seedAdmin(input)).outcome).toBe('created');

    const admin = await load();
    expect(admin).toMatchObject({
      role: 'admin',
      isSuperAdmin: true,
      emailVerified: true,
      name: 'First Admin',
    });
    expect(admin?.password).not.toBe(input.password);
    expect(await admin?.comparePassword(input.password)).toBe(true);
  });

  it('should change nothing when run again, even with another password', async () => {
    const { userId } = await seedAdmin(input);
    expect(await seedAdmin({ ...input, password: 'An0therPassword' })).toEqual({
      userId,
      outcome: 'unchanged',
    });
    expect(await User.countDocuments({ email: input.email })).toBe(1);
    expect(await (await load())?.comparePassword(input.password)).toBe(true);
  });

  it('should promote a verified user and keep their password', async () => {
    await User.create({ ...input, password: 'TheirOwn123', emailVerified: true });
    expect((await seedAdmin(input)).outcome).toBe('promoted');

    const admin = await load();
    expect(admin).toMatchObject({ role: 'admin', isSuperAdmin: true });
    expect(await admin?.comparePassword('TheirOwn123')).toBe(true);
  });

  it('should promote an unverified user only with their password', async () => {
    await User.create({ ...input, password: 'Squatter123' });
    await expect(seedAdmin(input)).rejects.toThrow(ConflictError);
    expect(await load()).toMatchObject({ role: 'user', isSuperAdmin: false });

    expect((await seedAdmin({ ...input, password: 'Squatter123' })).outcome).toBe('promoted');
    expect(await load()).toMatchObject({ role: 'admin', emailVerified: true });
  });

  it('should refuse a banned user', async () => {
    await User.create({ ...input, emailVerified: true, isBanned: true });
    await expect(seedAdmin(input)).rejects.toThrow('banned');
    expect(await load()).toMatchObject({ role: 'user' });
  });

  it.each([
    ['placeholder email', { email: '<YOUR_ADMIN_EMAIL>' }],
    ['placeholder password', { password: '<GENERATE_STRONG_PASSWORD_32_CHARS_MIN>' }],
    ['ChangeThis password', { password: 'ChangeThis123!' }],
    ['invalid email', { email: 'nobody' }],
    ['short password', { password: 'Ab1' }],
    ['password without a number', { password: 'OnlyLetters' }],
    ['password without upper case', { password: 'lowercase123' }],
  ])('should reject a %s without repeating the password', async (_label, override) => {
    const bad = { ...input, ...override };
    const error: Error = await seedAdmin(bad).then(
      () => { throw new Error('seedAdmin should have failed'); },
      (reason) => reason
    );
    expect(error).toBeInstanceOf(ValidationError);
    expect(error.message).not.toContain(bad.password);
    expect(await User.countDocuments({ email: input.email })).toBe(0);
  });

  it('should read the environment and name what is missing', () => {
    expect(
      readAdminInput({ ADMIN_EMAIL: ' First-Admin@Seed-Test.com ', ADMIN_PASSWORD: input.password })
    ).toEqual({ email: input.email, password: input.password, name: 'Administrator' });
    expect(() => readAdminInput({})).toThrow('ADMIN_EMAIL, ADMIN_PASSWORD');
    expect(() => readAdminInput({ ADMIN_EMAIL: input.email, ADMIN_PASSWORD: '' })).toThrow(
      ': ADMIN_PASSWORD'
    );
  });
});
