import User from '../models/user.model';

/**
 * Whether the owner of a link is banned, which disables the link. Anonymous links have
 * no owner. One lookup by _id that reads nothing else.
 */
export const isOwnerBanned = async (ownerId: unknown): Promise<boolean> =>
  !!ownerId && !!(await User.exists({ _id: ownerId, isBanned: true }));
