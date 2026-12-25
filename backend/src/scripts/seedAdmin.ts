import '../config/env'; // Loads and validates backend/.env before anything reads it
import { connectDB, disconnectDB } from '../config/database';
import { registerSchema } from '../middleware/auth.validation';
import User from '../models/user.model';
import { ConflictError, ValidationError } from '../utils/errorHandler';
import { logger } from '../utils/logger';

/**
 * Create or promote the first super admin from ADMIN_EMAIL, ADMIN_PASSWORD and
 * optionally ADMIN_NAME. Safe to run again: an existing super admin is left as is.
 */

const DEFAULT_ADMIN_NAME = 'Administrator';

/** Values copied from an example file instead of being filled in */
const PLACEHOLDER = /<|change[-_ ]?(this|me|in)|placeholder|your[-_ ]/i;

export interface AdminInput {
  email: string;
  password: string;
  name?: string;
}

export interface SeedAdminResult {
  userId: string;
  outcome: 'created' | 'promoted' | 'unchanged';
}

/**
 * Validate admin details with the same rules as registration.
 * Error messages never contain the password.
 */
const validateInput = (input: AdminInput): Required<AdminInput> => {
  const placeholders = (['email', 'password', 'name'] as const).filter((field) =>
    PLACEHOLDER.test(input[field] ?? '')
  );
  if (placeholders.length > 0) {
    throw new ValidationError(
      `Admin ${placeholders.join(' and ')} looks like an unedited placeholder. Set a real value.`
    );
  }

  const { error, value } = registerSchema.validate(
    { email: input.email, password: input.password, name: input.name || DEFAULT_ADMIN_NAME },
    { abortEarly: false }
  );
  if (error) {
    throw new ValidationError(error.details.map((detail) => detail.message).join('. '));
  }
  return value as Required<AdminInput>;
};

/**
 * Read the admin details from the environment
 */
export const readAdminInput = (env: NodeJS.ProcessEnv = process.env): AdminInput => {
  const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password, ADMIN_NAME: name } = env;
  if (!email || !password) {
    const missing = [!email && 'ADMIN_EMAIL', !password && 'ADMIN_PASSWORD'].filter(Boolean);
    throw new ValidationError(`Missing required environment variable(s): ${missing.join(', ')}`);
  }
  return validateInput({ email, password, name });
};

/**
 * Make sure a super admin with this email exists. Needs an open DB connection.
 *
 * An existing account keeps its own password and name. If its email was never
 * verified, anyone could have registered it, so it is promoted only when
 * `password` proves that whoever runs this owns the account.
 */
export const seedAdmin = async (input: AdminInput): Promise<SeedAdminResult> => {
  const { email, password, name } = validateInput(input);

  const existing = await User.findOne({ email }).select('+password');
  if (!existing) {
    const user = await User.create({
      email,
      password,
      name,
      role: 'admin',
      isSuperAdmin: true,
      emailVerified: true,
    });
    return { userId: String(user._id), outcome: 'created' };
  }

  const userId = String(existing._id);
  if (existing.isBanned) {
    throw new ConflictError('The account with this email is banned. Unban it or use another email.');
  }
  if (existing.role === 'admin' && existing.isSuperAdmin) {
    return { userId, outcome: 'unchanged' };
  }
  if (!existing.emailVerified && !(await existing.comparePassword(password))) {
    throw new ConflictError(
      'An account with this email exists, but its email was never verified and ADMIN_PASSWORD is ' +
        'not its password, so it may belong to someone else. Set ADMIN_PASSWORD to its current ' +
        'password, delete the account, or use another email.'
    );
  }

  existing.role = 'admin';
  existing.isSuperAdmin = true;
  existing.emailVerified = true;
  await existing.save();
  return { userId, outcome: 'promoted' };
};

const OUTCOME_MESSAGES: Record<SeedAdminResult['outcome'], string> = {
  created: 'Super admin created',
  promoted: 'Existing user promoted to super admin (their current password was kept)',
  unchanged: 'This user is already a super admin; nothing changed (their current password was kept)',
};

const main = async (): Promise<void> => {
  try {
    const input = readAdminInput();
    await connectDB();
    const { userId, outcome } = await seedAdmin(input);
    logger.info(`${OUTCOME_MESSAGES[outcome]}: ${userId}`);
  } catch (error) {
    // Only the message: error objects can carry the values being saved
    logger.error(`Admin seed failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  } finally {
    await disconnectDB();
  }
};

if (require.main === module) {
  void main();
}
