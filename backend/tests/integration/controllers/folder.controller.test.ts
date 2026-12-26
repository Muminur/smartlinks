import express from 'express';
import request from 'supertest';
import { Types } from 'mongoose';
import app from '../../../src/app';
import {
  createFolderController,
  deleteFolderController,
  getFolderController,
  getFolderLinksController,
  getFoldersController,
  moveLinksToFolderController,
  updateFolderController,
} from '../../../src/controllers/folder.controller';
import { errorHandler } from '../../../src/middleware/errorMiddleware';
import Folder, { IFolderDocument } from '../../../src/models/folder.model';
import Link, { ILinkDocument } from '../../../src/models/link.model';
import User from '../../../src/models/user.model';
import { authService } from '../../../src/services/auth.service';
import { clearDatabase } from '../../helpers/db.helper';

interface Account {
  id: Types.ObjectId;
  auth: string;
}

const createAccount = async (label: string): Promise<Account> => {
  const email = `folders-${label}@example.com`;
  const password = 'Test123456';
  const user = await User.create({ name: 'Folder Tester', email, password });
  const { tokens } = await authService.login({ email, password });
  return { id: user._id as Types.ObjectId, auth: `Bearer ${tokens.accessToken}` };
};

let owner: Account;
let stranger: Account;
let sequence = 0;

const createFolder = (
  account: Account,
  name: string,
  overrides: Record<string, unknown> = {}
): Promise<IFolderDocument> => Folder.create({ name, userId: account.id, ...overrides });

const createLink = (
  account: Account,
  folder: IFolderDocument | null,
  overrides: Record<string, unknown> = {}
): Promise<ILinkDocument> => {
  const slug = `fld${++sequence}`;
  return Link.create({
    slug,
    originalUrl: `https://example.com/${slug}`,
    shortUrl: `http://localhost:5000/${slug}`,
    userId: account.id,
    folderId: folder ? folder._id : null,
    ...overrides,
  });
};

type Method = 'get' | 'post' | 'put' | 'delete';

/** A request to /api/folders<path>, as the owner unless another account (or none) is given */
const call = (method: Method, path = '', account: Account | null = owner): request.Test => {
  const test = request(app)[method](`/api/folders${path}`);
  return account ? test.set('Authorization', account.auth) : test;
};

const folderIdOf = async (link: ILinkDocument): Promise<string | null> => {
  const stored = await Link.findById(link._id);
  return stored?.folderId ? String(stored.folderId) : null;
};

const parentIdOf = async (folder: IFolderDocument): Promise<string | null> => {
  const stored = await Folder.findById(folder._id);
  return stored?.parentId ? String(stored.parentId) : null;
};

describe('Folder API', () => {
  beforeAll(async () => {
    await clearDatabase();
    owner = await createAccount('owner');
    stranger = await createAccount('stranger');
  });

  beforeEach(async () => {
    await Promise.all([Folder.deleteMany({}), Link.deleteMany({})]);
  });

  afterAll(clearDatabase);

  describe('without a session', () => {
    const id = String(new Types.ObjectId());

    it.each<[Method, string]>([
      ['post', ''],
      ['get', ''],
      ['get', `/${id}`],
      ['put', `/${id}`],
      ['delete', `/${id}`],
      ['get', `/${id}/links`],
      ['post', `/${id}/links`],
    ])('%s /api/folders%s answers 401', async (method, path) => {
      const response = await call(method, path, null);

      expect(response.status).toBe(401);
      expect(response.body.success).toBe(false);
    });

    it('the controllers themselves refuse a request that no middleware authenticated', async () => {
      const unguarded = express();
      unguarded.use(express.json());
      unguarded.post('/', createFolderController);
      unguarded.get('/', getFoldersController);
      unguarded.get('/:id', getFolderController);
      unguarded.put('/:id', updateFolderController);
      unguarded.delete('/:id', deleteFolderController);
      unguarded.get('/:id/links', getFolderLinksController);
      unguarded.post('/:id/links', moveLinksToFolderController);
      unguarded.use(errorHandler);
      const folder = await createFolder(owner, 'Work');
      const link = await createLink(owner, null);

      const responses = [
        await request(unguarded).post('/').send({ name: 'New' }),
        await request(unguarded).get('/'),
        await request(unguarded).get(`/${folder._id}`),
        await request(unguarded).put(`/${folder._id}`).send({ name: 'Renamed' }),
        await request(unguarded).delete(`/${folder._id}`),
        await request(unguarded).get(`/${folder._id}/links`),
        await request(unguarded)
          .post(`/${folder._id}/links`)
          .send({ linkIds: [String(link._id)] }),
      ];

      for (const response of responses) {
        expect(response.status).toBe(401);
        expect(response.body).toEqual({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'User not authenticated' },
        });
      }
      // Nothing was created, renamed, deleted or moved
      expect((await Folder.find({})).map((stored) => stored.name)).toEqual(['Work']);
      expect(await folderIdOf(link)).toBeNull();
    });
  });

  describe('POST /api/folders', () => {
    it('creates a folder of the caller with the defaults', async () => {
      const response = await call('post').send({ name: 'Work' });

      expect(response.status).toBe(201);
      expect(response.body.message).toBe('Folder created successfully');
      expect(response.body.data.folder).toMatchObject({
        name: 'Work',
        userId: String(owner.id),
        color: '#6366f1',
        icon: 'folder',
        parentId: null,
        isArchived: false,
      });
      const stored = await Folder.findById(response.body.data.folder._id);
      expect(stored).toMatchObject({ name: 'Work', userId: owner.id });
    });

    it('stores the description, colour, icon and parent, and trims the name', async () => {
      const parent = await createFolder(owner, 'Parent');

      const response = await call('post').send({
        name: '  Campaigns  ',
        description: 'Spring',
        color: '#ff0000',
        icon: 'star',
        parentId: String(parent._id),
      });

      expect(response.status).toBe(201);
      expect(response.body.data.folder).toMatchObject({
        name: 'Campaigns',
        description: 'Spring',
        color: '#ff0000',
        icon: 'star',
        parentId: String(parent._id),
      });
    });

    it('refuses the folder of another account as the parent', async () => {
      const theirs = await createFolder(stranger, 'Theirs');

      const response = await call('post').send({ name: 'Mine', parentId: String(theirs._id) });

      expect(response.status).toBe(404);
      expect(response.body.error.message).toBe('Parent folder not found');
      expect(await Folder.countDocuments({ userId: owner.id })).toBe(0);
    });

    it('refuses a parent that does not exist', async () => {
      const response = await call('post').send({
        name: 'Mine',
        parentId: String(new Types.ObjectId()),
      });

      expect(response.status).toBe(404);
      expect(await Folder.countDocuments({})).toBe(0);
    });

    it('refuses a second folder with the same name, but not for another account', async () => {
      await createFolder(owner, 'Work');

      const again = await call('post').send({ name: 'Work' });
      expect(again.status).toBe(400);
      expect(again.body.error.message).toBe('A folder with this name already exists');
      expect(await Folder.countDocuments({ userId: owner.id })).toBe(1);

      const theirs = await call('post', '', stranger).send({ name: 'Work' });
      expect(theirs.status).toBe(201);
    });

    it('treats a name that differs in the spaces around it as the same name', async () => {
      await createFolder(owner, 'Work');

      const response = await call('post').send({ name: '  Work ' });

      expect(response.status).toBe(400);
      expect(response.body.error.message).toBe('A folder with this name already exists');
      expect(await Folder.countDocuments({ userId: owner.id })).toBe(1);
    });

    it.each([
      ['no name', {}, 'Folder name is required'],
      ['an empty name', { name: '   ' }, 'Folder name is required'],
      ['a name that is a number', { name: 5 }, 'Folder name must be a string'],
      ['a name that is a query operator', { name: { $gt: '' } }, 'Folder name must be a string'],
      [
        'a name of 101 characters',
        { name: 'n'.repeat(101) },
        'Folder name cannot exceed 100 characters',
      ],
      [
        'a colour that is no hex colour',
        { name: 'Work', color: 'red' },
        'Color must be a valid hex color',
      ],
      [
        'a description of 501 characters',
        { name: 'Work', description: 'd'.repeat(501) },
        'Description cannot exceed 500 characters',
      ],
    ])('answers 400 for %s', async (_case, body, message) => {
      const response = await call('post').send(body);

      expect(response.status).toBe(400);
      expect(response.body.error.message).toBe(message);
      expect(await Folder.countDocuments({})).toBe(0);
    });

    it('answers 400 for a request without a body', async () => {
      const response = await call('post');

      expect(response.status).toBe(400);
      expect(response.body.error.message).toBe('Folder name is required');
      expect(await Folder.countDocuments({})).toBe(0);
    });
  });

  describe('GET /api/folders', () => {
    const seed = async (): Promise<void> => {
      const beta = await createFolder(owner, 'Beta');
      await createFolder(owner, 'Alpha');
      const archive = await createFolder(owner, 'Archive', { isArchived: true });
      const theirs = await createFolder(stranger, 'Zeta');
      await createLink(owner, beta);
      await createLink(owner, beta);
      await createLink(owner, archive);
      await createLink(owner, null);
      await createLink(stranger, theirs);
    };

    const namesAndCounts = (response: request.Response) =>
      response.body.data.folders.map((folder: { name: string; linksCount: number }) => [
        folder.name,
        folder.linksCount,
      ]);

    it('lists the folders of the caller that are not archived, by name, with their number of links', async () => {
      await seed();

      const response = await call('get');

      expect(response.status).toBe(200);
      expect(namesAndCounts(response)).toEqual([
        ['Alpha', 0],
        ['Beta', 2],
      ]);
      expect(response.body.data.folders[0].userId).toBe(String(owner.id));
    });

    it('includes the archived folders when asked to', async () => {
      await seed();

      expect(namesAndCounts(await call('get').query({ includeArchived: 'true' }))).toEqual([
        ['Alpha', 0],
        ['Archive', 1],
        ['Beta', 2],
      ]);
      // Only "true" asks for them
      expect(namesAndCounts(await call('get').query({ includeArchived: '1' }))).toEqual([
        ['Alpha', 0],
        ['Beta', 2],
      ]);
    });

    it('answers an empty list for an account without folders', async () => {
      await createFolder(stranger, 'Zeta');

      const response = await call('get');

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ success: true, data: { folders: [] } });
    });

    it('answers 500 when the folders cannot be read', async () => {
      jest.spyOn(Folder, 'find').mockImplementation(() => {
        throw new Error('database is down');
      });

      const response = await call('get');

      expect(response.status).toBe(500);
      expect(response.body).toEqual({
        success: false,
        error: { code: 'INTERNAL_SERVER_ERROR', message: 'database is down' },
      });
    });
  });

  describe('GET /api/folders/:id', () => {
    it('answers with the folder and its number of links', async () => {
      const folder = await createFolder(owner, 'Work', { description: 'Things' });
      const other = await createFolder(owner, 'Other');
      await createLink(owner, folder);
      await createLink(owner, folder);
      await createLink(owner, other);

      const response = await call('get', `/${folder._id}`);

      expect(response.status).toBe(200);
      expect(response.body.data.folder).toMatchObject({
        _id: String(folder._id),
        name: 'Work',
        description: 'Things',
        linksCount: 2,
      });
    });

    it('counts no links for an empty folder', async () => {
      const folder = await createFolder(owner, 'Empty');

      const response = await call('get', `/${folder._id}`);

      expect(response.body.data.folder.linksCount).toBe(0);
    });

    it('answers 404 for the folder of another account', async () => {
      const theirs = await createFolder(stranger, 'Theirs');

      const response = await call('get', `/${theirs._id}`);

      expect(response.status).toBe(404);
      expect(response.body.error.message).toBe('Folder not found');
    });

    it('answers 404 for an unknown folder and 400 for an ID that is none', async () => {
      expect((await call('get', `/${new Types.ObjectId()}`)).status).toBe(404);

      const malformed = await call('get', '/not-an-id');
      expect(malformed.status).toBe(400);
      expect(malformed.body.error.message).toBe('Invalid folder ID');
    });
  });

  describe('PUT /api/folders/:id', () => {
    it('changes what is sent and keeps the rest', async () => {
      const folder = await createFolder(owner, 'Work', { description: 'Old', color: '#112233' });

      const response = await call('put', `/${folder._id}`).send({ description: 'New' });

      expect(response.status).toBe(200);
      expect(response.body.message).toBe('Folder updated successfully');
      expect(response.body.data.folder).toMatchObject({
        name: 'Work',
        description: 'New',
        color: '#112233',
        icon: 'folder',
        isArchived: false,
      });
    });

    it('changes the name, description, colour, icon and archived state', async () => {
      const folder = await createFolder(owner, 'Work');

      const response = await call('put', `/${folder._id}`).send({
        name: 'Renamed',
        description: 'Described',
        color: '#abcdef',
        icon: 'star',
        isArchived: true,
      });

      expect(response.status).toBe(200);
      expect(await Folder.findById(folder._id)).toMatchObject({
        name: 'Renamed',
        description: 'Described',
        color: '#abcdef',
        icon: 'star',
        isArchived: true,
      });
    });

    it('changes nothing for a request without a body', async () => {
      const folder = await createFolder(owner, 'Work', { description: 'Old' });

      const response = await call('put', `/${folder._id}`);

      expect(response.status).toBe(200);
      expect(await Folder.findById(folder._id)).toMatchObject({ name: 'Work', description: 'Old' });
    });

    it('refuses the name of another folder of the caller', async () => {
      const folder = await createFolder(owner, 'Work');
      await createFolder(owner, 'Home');
      await createFolder(stranger, 'Theirs');

      const taken = await call('put', `/${folder._id}`).send({ name: 'Home' });
      expect(taken.status).toBe(400);
      expect(taken.body.error.message).toBe('A folder with this name already exists');
      expect((await Folder.findById(folder._id))?.name).toBe('Work');

      // Its own name and a name that only another account uses are fine
      expect((await call('put', `/${folder._id}`).send({ name: 'Work' })).status).toBe(200);
      expect((await call('put', `/${folder._id}`).send({ name: 'Theirs' })).status).toBe(200);
      expect((await Folder.findById(folder._id))?.name).toBe('Theirs');
    });

    it('treats a name that differs in the spaces around it as the same name', async () => {
      const folder = await createFolder(owner, 'Work');
      await createFolder(owner, 'Home');

      const taken = await call('put', `/${folder._id}`).send({ name: ' Home  ' });
      expect(taken.status).toBe(400);
      expect(taken.body.error.message).toBe('A folder with this name already exists');

      // Its own name with spaces around it is no change
      expect((await call('put', `/${folder._id}`).send({ name: ' Work ' })).status).toBe(200);
      expect((await Folder.findById(folder._id))?.name).toBe('Work');
    });

    it('answers 404 for the folder of another account and leaves it alone', async () => {
      const theirs = await createFolder(stranger, 'Theirs');

      const response = await call('put', `/${theirs._id}`).send({ name: 'Taken over' });

      expect(response.status).toBe(404);
      expect((await Folder.findById(theirs._id))?.name).toBe('Theirs');
    });

    it('moves a folder below another folder of the caller and back to the top', async () => {
      const folder = await createFolder(owner, 'Work');
      const parent = await createFolder(owner, 'Parent');

      const moved = await call('put', `/${folder._id}`).send({ parentId: String(parent._id) });
      expect(moved.status).toBe(200);
      expect(await parentIdOf(folder)).toBe(String(parent._id));

      const back = await call('put', `/${folder._id}`).send({ parentId: null });
      expect(back.status).toBe(200);
      expect(await parentIdOf(folder)).toBeNull();
    });

    it('refuses a parent of another account and a parent that does not exist', async () => {
      const folder = await createFolder(owner, 'Work');
      const theirs = await createFolder(stranger, 'Theirs');

      for (const parentId of [String(theirs._id), String(new Types.ObjectId())]) {
        const response = await call('put', `/${folder._id}`).send({ parentId });
        expect(response.status).toBe(404);
        expect(response.body.error.message).toBe('Parent folder not found');
      }
      expect(await parentIdOf(folder)).toBeNull();
    });

    it('refuses to make a folder its own parent, however its ID is written', async () => {
      const folder = await createFolder(owner, 'Work');
      const id = String(folder._id);

      for (const [pathId, parentId] of [
        [id, id],
        [id, id.toUpperCase()],
        [id.toUpperCase(), id],
      ]) {
        const response = await call('put', `/${pathId}`).send({ parentId });
        expect(response.status).toBe(400);
        expect(response.body.error.message).toBe('A folder cannot be its own parent');
      }
      expect(await parentIdOf(folder)).toBeNull();
    });

    it('refuses to move a folder below one of its own subfolders', async () => {
      const top = await createFolder(owner, 'Top');
      const middle = await createFolder(owner, 'Middle', { parentId: top._id });
      const bottom = await createFolder(owner, 'Bottom', { parentId: middle._id });

      for (const subfolder of [middle, bottom]) {
        const response = await call('put', `/${top._id}`).send({ parentId: String(subfolder._id) });
        expect(response.status).toBe(400);
      }
      expect(await parentIdOf(top)).toBeNull();

      // Moving a subfolder elsewhere in the tree stays possible
      const sideways = await call('put', `/${bottom._id}`).send({ parentId: String(top._id) });
      expect(sideways.status).toBe(200);
      expect(await parentIdOf(bottom)).toBe(String(top._id));
    });

    it('still moves a folder below a branch that is broken already', async () => {
      const folder = await createFolder(owner, 'Work');
      // Two folders that are each other's parent, and one whose parent is gone
      const first = await createFolder(owner, 'First');
      const second = await createFolder(owner, 'Second', { parentId: first._id });
      await Folder.updateOne({ _id: first._id }, { parentId: second._id });
      const orphan = await createFolder(owner, 'Orphan', { parentId: new Types.ObjectId() });

      for (const parent of [first, orphan]) {
        const response = await call('put', `/${folder._id}`).send({ parentId: String(parent._id) });
        expect(response.status).toBe(200);
        expect(await parentIdOf(folder)).toBe(String(parent._id));
      }
    });

    it.each([
      ['an empty name', { name: '' }, 'Folder name is required'],
      ['a colour that is no hex colour', { color: 'red' }, 'Color must be a valid hex color'],
      ['an archived state that is no boolean', { isArchived: 'maybe' }, 'Invalid isArchived'],
    ])('answers 400 for %s and changes nothing', async (_case, body, message) => {
      const folder = await createFolder(owner, 'Work');

      const response = await call('put', `/${folder._id}`).send(body);

      expect(response.status).toBe(400);
      expect(response.body.error.message).toBe(message);
      expect(await Folder.findById(folder._id)).toMatchObject({
        name: 'Work',
        color: '#6366f1',
        isArchived: false,
      });
    });
  });

  describe('DELETE /api/folders/:id', () => {
    it('deletes the folder, frees its links and moves its subfolders one level up', async () => {
      const top = await createFolder(owner, 'Top');
      const middle = await createFolder(owner, 'Middle', { parentId: top._id });
      const bottom = await createFolder(owner, 'Bottom', { parentId: middle._id });
      const inMiddle = await createLink(owner, middle);
      const inBottom = await createLink(owner, bottom);

      const response = await call('delete', `/${middle._id}`);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ success: true, message: 'Folder deleted successfully' });
      expect(await Folder.findById(middle._id)).toBeNull();
      expect(await parentIdOf(bottom)).toBe(String(top._id));
      expect(await folderIdOf(inMiddle)).toBeNull();
      expect(await folderIdOf(inBottom)).toBe(String(bottom._id));
      expect(await Link.countDocuments({})).toBe(2);
    });

    it('moves the subfolders of a top-level folder to the top', async () => {
      const top = await createFolder(owner, 'Top');
      const child = await createFolder(owner, 'Child', { parentId: top._id });

      expect((await call('delete', `/${top._id}`)).status).toBe(200);

      expect(await parentIdOf(child)).toBeNull();
      expect(await Folder.countDocuments({ userId: owner.id })).toBe(1);
    });

    it('moves the links to another folder of the caller when asked to', async () => {
      const folder = await createFolder(owner, 'Work');
      const target = await createFolder(owner, 'Target');
      const link = await createLink(owner, folder);

      const response = await call('delete', `/${folder._id}`).query({
        moveLinksTo: String(target._id),
      });

      expect(response.status).toBe(200);
      expect(await Folder.findById(folder._id)).toBeNull();
      expect(await folderIdOf(link)).toBe(String(target._id));
    });

    it('refuses to move the links to the folder of another account, and deletes nothing', async () => {
      const folder = await createFolder(owner, 'Work');
      const theirs = await createFolder(stranger, 'Theirs');
      const link = await createLink(owner, folder);

      const response = await call('delete', `/${folder._id}`).query({
        moveLinksTo: String(theirs._id),
      });

      expect(response.status).toBe(404);
      expect(response.body.error.message).toBe('Target folder not found');
      expect(await Folder.findById(folder._id)).not.toBeNull();
      expect(await folderIdOf(link)).toBe(String(folder._id));
    });

    it('refuses to move the links to the folder that is being deleted', async () => {
      const folder = await createFolder(owner, 'Work');
      const link = await createLink(owner, folder);
      const id = String(folder._id);

      for (const moveLinksTo of [id, id.toUpperCase()]) {
        const response = await call('delete', `/${id}`).query({ moveLinksTo });
        expect(response.status).toBe(400);
      }
      // The folder is still there, and so is the link in it
      expect(await Folder.findById(folder._id)).not.toBeNull();
      expect(await folderIdOf(link)).toBe(id);
    });

    it('answers 404 for the folder of another account and leaves it and its links alone', async () => {
      const theirs = await createFolder(stranger, 'Theirs');
      const link = await createLink(stranger, theirs);

      const response = await call('delete', `/${theirs._id}`);

      expect(response.status).toBe(404);
      expect(await Folder.findById(theirs._id)).not.toBeNull();
      expect(await folderIdOf(link)).toBe(String(theirs._id));
    });
  });

  describe('GET /api/folders/:id/links', () => {
    const slugs = (response: request.Response): string[] =>
      response.body.data.links.map((link: { slug: string }) => link.slug);

    const seed = async () => {
      const folder = await createFolder(owner, 'Work');
      const other = await createFolder(owner, 'Other');
      const day = 24 * 60 * 60 * 1000;
      const oldest = await createLink(owner, folder, {
        clicks: 5,
        createdAt: new Date(Date.now() - 3 * day),
      });
      const middle = await createLink(owner, folder, {
        clicks: 9,
        password: 'open-sesame',
        createdAt: new Date(Date.now() - 2 * day),
      });
      const newest = await createLink(owner, folder, {
        clicks: 1,
        createdAt: new Date(Date.now() - day),
      });
      await createLink(owner, other);
      await createLink(owner, null);
      return { folder, oldest: oldest.slug, middle: middle.slug, newest: newest.slug };
    };

    it('lists the links of the folder, the newest first, without their password', async () => {
      const { folder, oldest, middle, newest } = await seed();

      const response = await call('get', `/${folder._id}/links`);

      expect(response.status).toBe(200);
      expect(slugs(response)).toEqual([newest, middle, oldest]);
      expect(response.body.data.pagination).toEqual({ page: 1, limit: 20, total: 3, pages: 1 });
      // Whether there is a password is told, the password is not
      expect(
        response.body.data.links.map(
          (link: { isPasswordProtected: boolean }) => link.isPasswordProtected
        )
      ).toEqual([false, true, false]);
      expect(JSON.stringify(response.body)).not.toContain('"password"');
    });

    it('pages through the links', async () => {
      const { folder, oldest, middle, newest } = await seed();
      const page = (number: string) =>
        call('get', `/${folder._id}/links`).query({ page: number, limit: '2' });

      const first = await page('1');
      expect(slugs(first)).toEqual([newest, middle]);
      expect(first.body.data.pagination).toEqual({ page: 1, limit: 2, total: 3, pages: 2 });

      const second = await page('2');
      expect(slugs(second)).toEqual([oldest]);
      expect(second.body.data.pagination).toEqual({ page: 2, limit: 2, total: 3, pages: 2 });

      expect(slugs(await page('3'))).toEqual([]);
    });

    it('sorts by the field asked for, in either direction', async () => {
      const { folder, oldest, middle, newest } = await seed();
      const sorted = (sort: string) => call('get', `/${folder._id}/links`).query({ sort });

      // Clicks: newest 1, oldest 5, middle 9
      expect(slugs(await sorted('clicks'))).toEqual([newest, oldest, middle]);
      expect(slugs(await sorted('-clicks'))).toEqual([middle, oldest, newest]);
    });

    it('answers an empty page for a folder without links', async () => {
      const folder = await createFolder(owner, 'Empty');

      const response = await call('get', `/${folder._id}/links`);

      expect(response.status).toBe(200);
      expect(response.body.data).toEqual({
        links: [],
        pagination: { page: 1, limit: 20, total: 0, pages: 0 },
      });
    });

    it('answers 404 for the folder of another account', async () => {
      const theirs = await createFolder(stranger, 'Theirs');
      await createLink(stranger, theirs);

      const response = await call('get', `/${theirs._id}/links`);

      expect(response.status).toBe(404);
      expect(response.body.data).toBeUndefined();
    });

    it.each([
      [{ page: '0' }, 'page and limit must be positive numbers'],
      [{ limit: 'many' }, 'page and limit must be positive numbers'],
      [{ sort: '$where' }, 'Invalid sort parameter'],
    ])('answers 400 for %j', async (query, message) => {
      const folder = await createFolder(owner, 'Work');

      const response = await call('get', `/${folder._id}/links`).query(query);

      expect(response.status).toBe(400);
      expect(response.body.error.message).toBe(message);
    });
  });

  describe('POST /api/folders/:id/links', () => {
    it('moves the links of the caller into the folder and says how many', async () => {
      const folder = await createFolder(owner, 'Work');
      const elsewhere = await createFolder(owner, 'Elsewhere');
      const first = await createLink(owner, null);
      const second = await createLink(owner, elsewhere);
      const untouched = await createLink(owner, elsewhere);
      const theirs = await createLink(stranger, null);

      const response = await call('post', `/${folder._id}/links`).send({
        linkIds: [
          String(first._id),
          String(second._id),
          String(theirs._id),
          String(new Types.ObjectId()),
        ],
      });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        success: true,
        data: { modifiedCount: 2 },
        message: '2 links moved successfully',
      });
      expect(await folderIdOf(first)).toBe(String(folder._id));
      expect(await folderIdOf(second)).toBe(String(folder._id));
      expect(await folderIdOf(untouched)).toBe(String(elsewhere._id));
      // The link of the other account stays where it was
      expect(await folderIdOf(theirs)).toBeNull();
    });

    it('counts the links that it moved, not those that were in the folder already', async () => {
      const folder = await createFolder(owner, 'Work');
      const elsewhere = await createFolder(owner, 'Elsewhere');
      const alreadyThere = await createLink(owner, folder);
      const fromElsewhere = await createLink(owner, elsewhere);
      const uncategorized = await createLink(owner, null);

      const response = await call('post', `/${folder._id}/links`).send({
        // One of the links that move is in the list twice
        linkIds: [
          String(alreadyThere._id),
          String(fromElsewhere._id),
          String(uncategorized._id),
          String(uncategorized._id),
        ],
      });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        success: true,
        data: { modifiedCount: 2 },
        message: '2 links moved successfully',
      });
      for (const link of [alreadyThere, fromElsewhere, uncategorized]) {
        expect(await folderIdOf(link)).toBe(String(folder._id));
      }
    });

    it('moves nothing when the links are in the folder already, and leaves them as they are', async () => {
      const folder = await createFolder(owner, 'Work');
      const link = await createLink(owner, folder, { updatedAt: new Date('2024-05-01T00:00:00Z') });

      const response = await call('post', `/${folder._id}/links`).send({
        linkIds: [String(link._id)],
      });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        success: true,
        data: { modifiedCount: 0 },
        message: '0 links moved successfully',
      });
      const stored = await Link.findById(link._id);
      expect(String(stored?.folderId)).toBe(String(folder._id));
      // It was not moved, so it was not changed either
      expect(stored?.updatedAt).toEqual(link.updatedAt);
    });

    it('takes links out of their folder with "uncategorized"', async () => {
      const folder = await createFolder(owner, 'Work');
      const link = await createLink(owner, folder);
      const theirFolder = await createFolder(stranger, 'Theirs');
      const theirs = await createLink(stranger, theirFolder);

      const response = await call('post', '/uncategorized/links').send({
        linkIds: [String(link._id), String(theirs._id)],
      });

      expect(response.status).toBe(200);
      expect(response.body.data.modifiedCount).toBe(1);
      expect(await folderIdOf(link)).toBeNull();
      expect(await folderIdOf(theirs)).toBe(String(theirFolder._id));
    });

    it.each([['uncategorized'], ['null']])(
      'counts the links that "%s" took out of a folder, not those that were in none',
      async (target) => {
        const folder = await createFolder(owner, 'Work');
        const inFolder = await createLink(owner, folder);
        const inNone = await createLink(owner, null);
        // Stored without the field, as links created through the API without a folder are
        const neverFiled = await createLink(owner, null);
        await Link.collection.updateOne({ _id: neverFiled._id }, { $unset: { folderId: '' } });

        const response = await call('post', `/${target}/links`).send({
          linkIds: [String(inFolder._id), String(inNone._id), String(neverFiled._id)],
        });

        expect(response.status).toBe(200);
        expect(response.body).toEqual({
          success: true,
          data: { modifiedCount: 1 },
          message: '1 links moved successfully',
        });
        for (const link of [inFolder, inNone, neverFiled]) {
          expect(await folderIdOf(link)).toBeNull();
        }
      }
    );

    it('moves nothing for an empty list', async () => {
      const folder = await createFolder(owner, 'Work');

      const response = await call('post', `/${folder._id}/links`).send({ linkIds: [] });

      expect(response.status).toBe(200);
      expect(response.body.message).toBe('0 links moved successfully');
    });

    it('refuses to move links into the folder of another account', async () => {
      const theirs = await createFolder(stranger, 'Theirs');
      const link = await createLink(owner, null);

      const response = await call('post', `/${theirs._id}/links`).send({
        linkIds: [String(link._id)],
      });

      expect(response.status).toBe(404);
      expect(response.body.error.message).toBe('Folder not found');
      expect(await folderIdOf(link)).toBeNull();
    });

    it.each([
      ['no body', undefined],
      ['linkIds that is no list', { linkIds: String(new Types.ObjectId()) }],
      ['a list with something that is no ID', { linkIds: [String(new Types.ObjectId()), 'nope'] }],
    ])('answers 400 for %s', async (_case, body) => {
      const folder = await createFolder(owner, 'Work');
      const request = call('post', `/${folder._id}/links`);

      const response = await (body === undefined ? request : request.send(body));

      expect(response.status).toBe(400);
      expect(response.body.error.message).toBe('linkIds must be an array of link IDs');
    });
  });
});
