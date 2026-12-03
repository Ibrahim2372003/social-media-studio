import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

/** Same database requirements as the auth e2e suite. */
const describeDb = process.env.DATABASE_URL ? describe : describe.skip;

describeDb('Campaigns and posts (database-backed e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let token: string;
  let otherToken: string;

  const http = () => request(app.getHttpServer());
  const auth = (t = token) => ({ Authorization: `Bearer ${t}` });
  const future = () => new Date(Date.now() + 86_400_000).toISOString();

  async function register(email: string): Promise<string> {
    const res = await http()
      .post('/auth/register')
      .send({ email, password: 'phase3-test-password' })
      .expect(201);
    return res.body.accessToken as string;
  }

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
    await prisma.post.deleteMany();
    await prisma.campaign.deleteMany();
    await prisma.refreshToken.deleteMany();
    await prisma.user.deleteMany();
    token = await register('owner@example.com');
    otherToken = await register('other@example.com');
  });

  it('requires authentication', async () => {
    await http().get('/campaigns').expect(401);
    await http().get('/posts').expect(401);
  });

  describe('campaigns', () => {
    it('creates, reads, updates, filters, paginates and deletes', async () => {
      const created = await http()
        .post('/campaigns')
        .set(auth())
        .send({ name: 'Launch', goal: 'Awareness' })
        .expect(201);
      expect(created.body.status).toBe('ACTIVE');
      const id = created.body.id as string;

      await http().post('/campaigns').set(auth()).send({ name: 'Winter sale' }).expect(201);
      await http().post('/campaigns').set(auth()).send({ name: '' }).expect(400);

      await http().patch(`/campaigns/${id}`).set(auth()).send({ status: 'ARCHIVED' }).expect(200);

      const archived = await http().get('/campaigns?status=ARCHIVED').set(auth()).expect(200);
      expect(archived.body.total).toBe(1);
      expect(archived.body.items[0].name).toBe('Launch');

      const search = await http().get('/campaigns?q=winter').set(auth()).expect(200);
      expect(search.body.items.map((c: { name: string }) => c.name)).toEqual(['Winter sale']);

      const paged = await http().get('/campaigns?page=2&pageSize=1').set(auth()).expect(200);
      expect(paged.body).toMatchObject({ page: 2, pageSize: 1, total: 2 });
      expect(paged.body.items).toHaveLength(1);
      await http().get('/campaigns?pageSize=1000').set(auth()).expect(400);

      await http().delete(`/campaigns/${id}`).set(auth()).expect(204);
      await http().get(`/campaigns/${id}`).set(auth()).expect(404);
    });

    it("never exposes another user's campaigns", async () => {
      const { body } = await http()
        .post('/campaigns')
        .set(auth())
        .send({ name: 'Mine' })
        .expect(201);
      await http().get(`/campaigns/${body.id}`).set(auth(otherToken)).expect(404);
      await http()
        .patch(`/campaigns/${body.id}`)
        .set(auth(otherToken))
        .send({ name: 'Hacked' })
        .expect(404);
      await http().delete(`/campaigns/${body.id}`).set(auth(otherToken)).expect(404);
      const list = await http().get('/campaigns').set(auth(otherToken)).expect(200);
      expect(list.body.total).toBe(0);
    });

    it('deleting a campaign keeps its posts', async () => {
      const camp = await http().post('/campaigns').set(auth()).send({ name: 'Temp' }).expect(201);
      const post = await http()
        .post('/posts')
        .set(auth())
        .send({ content: 'kept', campaignId: camp.body.id })
        .expect(201);
      await http().delete(`/campaigns/${camp.body.id}`).set(auth()).expect(204);
      const after = await http().get(`/posts/${post.body.id}`).set(auth()).expect(200);
      expect(after.body.campaignId).toBeNull();
    });
  });

  describe('posts', () => {
    it('creates a draft with a first version and platform metadata', async () => {
      const res = await http()
        .post('/posts')
        .set(auth())
        .send({ content: 'مرحبا بالعالم', targetPlatforms: ['X', 'LINKEDIN'] })
        .expect(201);
      expect(res.body.status).toBe('DRAFT');
      expect(res.body.targetPlatforms).toEqual(['X', 'LINKEDIN']);
      expect(res.body.currentVersion).toMatchObject({
        number: 1,
        source: 'USER',
        content: 'مرحبا بالعالم',
      });
    });

    it('rejects invalid input', async () => {
      await http()
        .post('/posts')
        .set(auth())
        .send({ content: 'x', targetPlatforms: ['MYSPACE'] })
        .expect(400);
      await http()
        .post('/posts')
        .set(auth())
        .send({ content: 'x', campaignId: 'nope' })
        .expect(400);
      await http()
        .post('/posts')
        .set(auth())
        .send({ content: 'x', targetPlatforms: ['X', 'X'] })
        .expect(400);
    });

    it("cannot attach a post to someone else's campaign", async () => {
      const camp = await http()
        .post('/campaigns')
        .set(auth())
        .send({ name: 'Private' })
        .expect(201);
      await http()
        .post('/posts')
        .set(auth(otherToken))
        .send({ content: 'sneaky', campaignId: camp.body.id })
        .expect(404);
    });

    it("never exposes another user's posts", async () => {
      const post = await http().post('/posts').set(auth()).send({ content: 'secret' }).expect(201);
      const id = post.body.id as string;
      await http().get(`/posts/${id}`).set(auth(otherToken)).expect(404);
      await http().patch(`/posts/${id}`).set(auth(otherToken)).send({ content: 'x' }).expect(404);
      await http()
        .post(`/posts/${id}/status`)
        .set(auth(otherToken))
        .send({ status: 'READY' })
        .expect(404);
      await http().get(`/posts/${id}/versions`).set(auth(otherToken)).expect(404);
      await http().delete(`/posts/${id}`).set(auth(otherToken)).expect(404);
      const list = await http().get('/posts').set(auth(otherToken)).expect(200);
      expect(list.body.total).toBe(0);
    });

    it('keeps a version history and restores without rewriting it', async () => {
      const created = await http().post('/posts').set(auth()).send({ content: 'v1' }).expect(201);
      const id = created.body.id as string;
      const v1 = created.body.currentVersion.id as string;

      const edited = await http()
        .patch(`/posts/${id}`)
        .set(auth())
        .send({ content: 'v2' })
        .expect(200);
      expect(edited.body.currentVersion).toMatchObject({
        number: 2,
        content: 'v2',
        parentVersionId: v1,
      });

      // Same content again does not create a new version.
      await http().patch(`/posts/${id}`).set(auth()).send({ content: 'v2' }).expect(200);

      const restored = await http()
        .post(`/posts/${id}/versions/${v1}/restore`)
        .set(auth())
        .expect(200);
      expect(restored.body.currentVersion).toMatchObject({
        number: 3,
        content: 'v1',
        source: 'RESTORED',
      });

      const versions = await http().get(`/posts/${id}/versions`).set(auth()).expect(200);
      expect(versions.body.map((v: { number: number }) => v.number)).toEqual([3, 2, 1]);
    });

    it('rejects an edit based on a stale version (AI-editing contract)', async () => {
      const created = await http().post('/posts').set(auth()).send({ content: 'base' }).expect(201);
      const id = created.body.id as string;
      const base = created.body.currentVersion.id as string;
      await http()
        .patch(`/posts/${id}`)
        .set(auth())
        .send({ content: 'newer', baseVersionId: base })
        .expect(200);
      const stale = await http()
        .patch(`/posts/${id}`)
        .set(auth())
        .send({ content: 'late suggestion', baseVersionId: base })
        .expect(409);
      expect(stale.body.currentVersionId).toBeTruthy();
      const current = await http().get(`/posts/${id}`).set(auth()).expect(200);
      expect(current.body.currentVersion.content).toBe('newer');
    });

    it('walks the status flow with validation', async () => {
      const created = await http()
        .post('/posts')
        .set(auth())
        .send({ content: 'ship it', targetPlatforms: ['X'] })
        .expect(201);
      const id = created.body.id as string;

      await http()
        .post(`/posts/${id}/status`)
        .set(auth())
        .send({ status: 'SCHEDULED' })
        .expect(409);
      await http().post(`/posts/${id}/status`).set(auth()).send({ status: 'READY' }).expect(200);

      await http()
        .post(`/posts/${id}/status`)
        .set(auth())
        .send({ status: 'SCHEDULED' })
        .expect(400);
      await http()
        .post(`/posts/${id}/status`)
        .set(auth())
        .send({ status: 'SCHEDULED', scheduledAt: '2000-01-01T00:00:00Z' })
        .expect(400);
      const when = future();
      const scheduled = await http()
        .post(`/posts/${id}/status`)
        .set(auth())
        .send({ status: 'SCHEDULED', scheduledAt: when })
        .expect(200);
      expect(scheduled.body.status).toBe('SCHEDULED');
      expect(new Date(scheduled.body.scheduledAt).toISOString()).toBe(when);

      await http().patch(`/posts/${id}`).set(auth()).send({ content: 'late edit' }).expect(409);

      const back = await http()
        .post(`/posts/${id}/status`)
        .set(auth())
        .send({ status: 'DRAFT' })
        .expect(200);
      expect(back.body.scheduledAt).toBeNull();
    });

    it('reschedules a scheduled post before anything is published', async () => {
      const created = await http()
        .post('/posts')
        .set(auth())
        .send({ content: 'calendar test', targetPlatforms: ['X'] })
        .expect(201);
      const id = created.body.id as string;
      await http().post(`/posts/${id}/status`).set(auth()).send({ status: 'READY' }).expect(200);
      const first = future();
      await http()
        .post(`/posts/${id}/status`)
        .set(auth())
        .send({ status: 'SCHEDULED', scheduledAt: first })
        .expect(200);

      // A reschedule keeps the status but still needs a valid future time.
      await http()
        .post(`/posts/${id}/status`)
        .set(auth())
        .send({ status: 'SCHEDULED' })
        .expect(400);
      await http()
        .post(`/posts/${id}/status`)
        .set(auth())
        .send({ status: 'SCHEDULED', scheduledAt: '2000-01-01T00:00:00Z' })
        .expect(400);

      const later = new Date(Date.now() + 3 * 86_400_000).toISOString();
      const moved = await http()
        .post(`/posts/${id}/status`)
        .set(auth())
        .send({ status: 'SCHEDULED', scheduledAt: later })
        .expect(200);
      expect(moved.body.status).toBe('SCHEDULED');
      expect(new Date(moved.body.scheduledAt).toISOString()).toBe(later);

      // Once the post is publishing, the calendar must not pretend it can move.
      const versionId = moved.body.currentVersion.id as string;
      await prisma.delivery.create({
        data: {
          userId: moved.body.userId as string,
          postId: id,
          postVersionId: versionId,
          platform: 'X',
          idempotencyKey: `reschedule-test-${id}`,
        },
      });
      await http()
        .post(`/posts/${id}/status`)
        .set(auth())
        .send({ status: 'SCHEDULED', scheduledAt: future() })
        .expect(409);
    });

    it('blocks READY when content breaks a platform limit', async () => {
      const created = await http()
        .post('/posts')
        .set(auth())
        .send({ content: 'a'.repeat(300), targetPlatforms: ['X'] })
        .expect(201);
      await http()
        .post(`/posts/${created.body.id}/status`)
        .set(auth())
        .send({ status: 'READY' })
        .expect(400);
      await http()
        .patch(`/posts/${created.body.id}`)
        .set(auth())
        .send({ targetPlatforms: ['LINKEDIN'] })
        .expect(200);
      await http()
        .post(`/posts/${created.body.id}/status`)
        .set(auth())
        .send({ status: 'READY' })
        .expect(200);
    });

    it('editing a READY post sends it back to DRAFT', async () => {
      const created = await http()
        .post('/posts')
        .set(auth())
        .send({ content: 'ok', targetPlatforms: ['X'] })
        .expect(201);
      await http()
        .post(`/posts/${created.body.id}/status`)
        .set(auth())
        .send({ status: 'READY' })
        .expect(200);
      const edited = await http()
        .patch(`/posts/${created.body.id}`)
        .set(auth())
        .send({ content: 'changed' })
        .expect(200);
      expect(edited.body.status).toBe('DRAFT');
    });

    it('filters and paginates the list', async () => {
      const camp = await http().post('/campaigns').set(auth()).send({ name: 'C' }).expect(201);
      await http()
        .post('/posts')
        .set(auth())
        .send({ content: 'alpha', campaignId: camp.body.id, targetPlatforms: ['X'] })
        .expect(201);
      await http()
        .post('/posts')
        .set(auth())
        .send({ content: 'beta', targetPlatforms: ['LINKEDIN'] })
        .expect(201);
      await http().post('/posts').set(auth()).send({ content: 'gamma' }).expect(201);

      const byCampaign = await http()
        .get(`/posts?campaignId=${camp.body.id}`)
        .set(auth())
        .expect(200);
      expect(
        byCampaign.body.items.map(
          (p: { currentVersion: { content: string } }) => p.currentVersion.content,
        ),
      ).toEqual(['alpha']);
      const byPlatform = await http().get('/posts?platform=LINKEDIN').set(auth()).expect(200);
      expect(byPlatform.body.total).toBe(1);
      const bySearch = await http().get('/posts?q=GAM').set(auth()).expect(200);
      expect(bySearch.body.total).toBe(1);
      const byStatus = await http().get('/posts?status=READY').set(auth()).expect(200);
      expect(byStatus.body.total).toBe(0);
      const page = await http().get('/posts?page=2&pageSize=2').set(auth()).expect(200);
      expect(page.body).toMatchObject({ page: 2, pageSize: 2, total: 3 });
      expect(page.body.items).toHaveLength(1);
    });

    it('deletes a post and its versions', async () => {
      const created = await http().post('/posts').set(auth()).send({ content: 'bye' }).expect(201);
      await http().delete(`/posts/${created.body.id}`).set(auth()).expect(204);
      await http().get(`/posts/${created.body.id}`).set(auth()).expect(404);
      expect(await prisma.postVersion.count()).toBe(0);
    });
  });
});
