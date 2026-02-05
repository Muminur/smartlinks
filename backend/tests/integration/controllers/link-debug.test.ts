import request from 'supertest';
import app from '../../../src/app';

describe('Link Controller Debug', () => {
  it('should test POST /api/links/shorten', async () => {
    // First register a user
    const uniqueId = `${Date.now()}_${Math.random().toString(36).substring(7)}`;
    const email = `link_test_${uniqueId}@example.com`;
    const password = 'Test123456';

    const regRes = await request(app)
      .post('/api/auth/register')
      .send({
        email,
        password,
        name: 'Test User',
      });

    console.log('Registration response:', JSON.stringify(regRes.body, null, 2));

    const authToken = regRes.body.data.accessToken;

    // Now try to create a link
    const linkData = {
      originalUrl: 'https://www.example.com',
      title: 'Example Website',
      description: 'A test link',
      tags: ['test', 'example'],
    };

    const res = await request(app)
      .post('/api/links/shorten')
      .set('Authorization', `Bearer ${authToken}`)
      .send(linkData);

    console.log('Link creation status:', res.status);
    console.log('Link creation response:', JSON.stringify(res.body, null, 2));
  });
});
