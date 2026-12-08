import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

/**
 * Demo and guest mode, end to end against a real database.
 *
 * Runs only when DATABASE_URL points at a database with the migrations
 * applied, same contract as the other e2e suites.
 */
const describeDb = process.env.DATABASE_URL ? describe : describe.skip;

describeDb('Demo and guest sessions (database-backed e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await prisma.refreshToken.deleteMany();
    await prisma.user.deleteMany();
  });

  const server = () => app.getHttpServer();

  async function startDemo() {
    const res = await request(server()).post('/auth/demo').expect(201);
    return res.body as {
      accessToken: string;
      refreshToken: string;
      mode: string;
      user: { id: string; email: string | null };
    };
  }

  async function startGuest() {
    const res = await request(server()).post('/auth/guest').expect(200);
    return res.body as { accessToken: string; refreshToken: string; mode: string };
  }

  async function registerUser(email = 'owner@example.com') {
    const res = await request(server())
      .post('/auth/register')
      .send({ email, password: 'phase2-test-password', name: 'Owner' })
      .expect(201);
    return res.body as { accessToken: string; refreshToken: string };
  }

  it('starts a demo session seeded with sample content', async () => {
    const demo = await startDemo();
    expect(demo.mode).toBe('demo');
    expect(demo.user.email).toMatch(/@demo\.studio\.local$/);

    const me = await request(server())
      .get('/auth/me')
      .set('Authorization', `Bearer ${demo.accessToken}`)
      .expect(200);
    expect(me.body.role).toBe('DEMO');
    expect(me.body.name).toBe('Demo visitor');

    const campaigns = await request(server())
      .get('/campaigns')
      .set('Authorization', `Bearer ${demo.accessToken}`)
      .expect(200);
    expect(campaigns.body.total).toBe(2);

    const posts = await request(server())
      .get('/posts')
      .set('Authorization', `Bearer ${demo.accessToken}`)
      .expect(200);
    expect(posts.body.total).toBe(7);
  });

  it('keeps demo visitors apart from each other', async () => {
    const first = await startDemo();
    const second = await startDemo();

    await request(server())
      .post('/campaigns')
      .set('Authorization', `Bearer ${first.accessToken}`)
      .send({ name: 'Only in demo one' })
      .expect(201);

    const firstList = await request(server())
      .get('/campaigns')
      .set('Authorization', `Bearer ${first.accessToken}`)
      .expect(200);
    const secondList = await request(server())
      .get('/campaigns')
      .set('Authorization', `Bearer ${second.accessToken}`)
      .expect(200);

    expect(firstList.body.items.map((c: { name: string }) => c.name)).toContain('Only in demo one');
    expect(secondList.body.items.map((c: { name: string }) => c.name)).not.toContain(
      'Only in demo one',
    );
  });

  it('keeps a demo session away from a real account', async () => {
    const owner = await registerUser();
    await request(server())
      .post('/campaigns')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ name: 'A real campaign' })
      .expect(201);

    const demo = await startDemo();
    const list = await request(server())
      .get('/campaigns')
      .set('Authorization', `Bearer ${demo.accessToken}`)
      .expect(200);
    expect(list.body.items.map((c: { name: string }) => c.name)).not.toContain('A real campaign');
  });

  it('keeps the demo role across a refresh-token rotation', async () => {
    const demo = await startDemo();
    const refreshed = await request(server())
      .post('/auth/refresh')
      .send({ refreshToken: demo.refreshToken })
      .expect(200);

    const me = await request(server())
      .get('/auth/me')
      .set('Authorization', `Bearer ${refreshed.body.accessToken}`)
      .expect(200);
    expect(me.body.role).toBe('DEMO');
  });

  it('gives a guest read-only access to the showcase account', async () => {
    const guest = await startGuest();
    expect(guest.mode).toBe('guest');

    const me = await request(server())
      .get('/auth/me')
      .set('Authorization', `Bearer ${guest.accessToken}`)
      .expect(200);
    expect(me.body.role).toBe('GUEST');
    expect(me.body.email).toBeNull();

    const campaigns = await request(server())
      .get('/campaigns')
      .set('Authorization', `Bearer ${guest.accessToken}`)
      .expect(200);
    expect(campaigns.body.total).toBe(2);

    const showcase = await prisma.user.findUnique({
      where: { email: 'guest-showcase@demo.studio.local' },
    });
    expect(showcase?.isShowcase).toBe(true);
  });

  it('refuses every write from a guest token, server-side', async () => {
    const guest = await startGuest();
    const auth = { Authorization: `Bearer ${guest.accessToken}` };

    const campaigns = await request(server()).get('/campaigns').set(auth).expect(200);
    const campaignId = campaigns.body.items[0].id as string;
    const posts = await request(server()).get('/posts').set(auth).expect(200);
    const postId = posts.body.items[0].id as string;

    const create = await request(server())
      .post('/campaigns')
      .set(auth)
      .send({ name: 'Nope' })
      .expect(403);
    expect(create.body.error).toBe('guest_read_only');

    const patch = await request(server())
      .patch(`/campaigns/${campaignId}`)
      .set(auth)
      .send({ name: 'Renamed' })
      .expect(403);
    expect(patch.body.error).toBe('guest_read_only');

    await request(server()).delete(`/campaigns/${campaignId}`).set(auth).expect(403);
    await request(server()).post('/posts').set(auth).send({ content: 'Nope' }).expect(403);
    await request(server())
      .patch(`/posts/${postId}`)
      .set(auth)
      .send({ content: 'Nope' })
      .expect(403);
    await request(server())
      .post(`/posts/${postId}/status`)
      .set(auth)
      .send({ status: 'READY' })
      .expect(403);

    // Nothing moved underneath: the sample content is untouched.
    const after = await request(server()).get('/campaigns').set(auth).expect(200);
    expect(after.body.total).toBe(2);
    expect(after.body.items.find((c: { id: string }) => c.id === campaignId).name).not.toBe(
      'Renamed',
    );
  });

  it('keeps a guest away from a demo visitor’s content', async () => {
    const demo = await startDemo();
    await request(server())
      .post('/campaigns')
      .set('Authorization', `Bearer ${demo.accessToken}`)
      .send({ name: 'Demo only campaign' })
      .expect(201);

    const guest = await startGuest();
    const list = await request(server())
      .get('/campaigns')
      .set('Authorization', `Bearer ${guest.accessToken}`)
      .expect(200);
    expect(list.body.items.map((c: { name: string }) => c.name)).not.toContain(
      'Demo only campaign',
    );
  });

  it('closes a demo session and removes its data', async () => {
    const demo = await startDemo();
    const demoUserId = demo.user.id;

    await request(server())
      .delete('/auth/demo')
      .set('Authorization', `Bearer ${demo.accessToken}`)
      .expect(200)
      .expect({ deleted: true });

    expect(await prisma.user.findUnique({ where: { id: demoUserId } })).toBeNull();
    expect(await prisma.campaign.count({ where: { userId: demoUserId } })).toBe(0);
    expect(await prisma.post.count({ where: { userId: demoUserId } })).toBe(0);

    // The leftover token is a signed-out session, not a server error.
    await request(server())
      .get('/auth/me')
      .set('Authorization', `Bearer ${demo.accessToken}`)
      .expect(401);
  });

  it('refuses to close a real account or a guest session through the demo route', async () => {
    const owner = await registerUser();
    await request(server())
      .delete('/auth/demo')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(403);
    expect(await prisma.user.count({ where: { email: 'owner@example.com' } })).toBe(1);

    const guest = await startGuest();
    await request(server())
      .delete('/auth/demo')
      .set('Authorization', `Bearer ${guest.accessToken}`)
      .expect(403);
  });

  it('leaves real signup and login exactly as they were', async () => {
    const owner = await registerUser('still-works@example.com');

    const me = await request(server())
      .get('/auth/me')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .expect(200);
    expect(me.body.role).toBe('USER');
    expect(me.body.email).toBe('still-works@example.com');

    const login = await request(server())
      .post('/auth/login')
      .send({ email: 'still-works@example.com', password: 'phase2-test-password' })
      .expect(200);
    expect(login.body.accessToken).toBeTruthy();

    // A normal account starts empty and can still write.
    const campaigns = await request(server())
      .get('/campaigns')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .expect(200);
    expect(campaigns.body.total).toBe(0);

    await request(server())
      .post('/campaigns')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .send({ name: 'Still works' })
      .expect(201);
  });
});
