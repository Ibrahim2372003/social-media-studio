import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const describeDb = process.env.DATABASE_URL ? describe : describe.skip;

describeDb('AI writing assistant (database-backed e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let token: string;
  let otherToken: string;

  const http = () => request(app.getHttpServer());
  const auth = (t = token) => ({ Authorization: `Bearer ${t}` });

  async function register(email: string): Promise<string> {
    const res = await http()
      .post('/auth/register')
      .send({ email, password: 'phase8-test-password' })
      .expect(201);
    return res.body.accessToken as string;
  }

  async function createPost(content: string, platforms = ['X']) {
    const res = await http()
      .post('/posts')
      .set(auth())
      .send({ content, targetPlatforms: platforms })
      .expect(201);
    return res.body as { id: string; currentVersion: { id: string } };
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

  it('requires authentication and ownership', async () => {
    const post = await createPost('teh post');
    await http().post(`/posts/${post.id}/ai`).send({ operation: 'CORRECT' }).expect(401);
    await http()
      .post(`/posts/${post.id}/ai`)
      .set(auth(otherToken))
      .send({ operation: 'CORRECT' })
      .expect(404);
  });

  it('validates the request', async () => {
    const post = await createPost('hello');
    await http().post(`/posts/${post.id}/ai`).set(auth()).send({ operation: 'DANCE' }).expect(400);
    await http().post(`/posts/${post.id}/ai`).set(auth()).send({ operation: 'ADAPT' }).expect(400);
    await http()
      .post(`/posts/${post.id}/ai`)
      .set(auth())
      .send({ operation: 'ALTERNATIVES', count: 9 })
      .expect(400);
  });

  it('suggests without changing the saved post, then accepts through the version contract', async () => {
    const post = await createPost('teh launch  is today ,really');
    const res = await http()
      .post(`/posts/${post.id}/ai`)
      .set(auth())
      .send({ operation: 'IMPROVE' })
      .expect(200);
    expect(res.body.baseVersionId).toBe(post.currentVersion.id);
    expect(res.body.result.text).toBe('The launch is today, really');

    const versions = await http().get(`/posts/${post.id}/versions`).set(auth()).expect(200);
    expect(versions.body).toHaveLength(1);

    const accepted = await http()
      .patch(`/posts/${post.id}`)
      .set(auth())
      .send({
        content: res.body.result.text,
        baseVersionId: res.body.baseVersionId,
        source: 'AI_ACCEPTED',
      })
      .expect(200);
    expect(accepted.body.currentVersion.content).toBe(res.body.result.text);

    const after = await http().get(`/posts/${post.id}/versions`).set(auth()).expect(200);
    expect(after.body).toHaveLength(2);
    expect(after.body[0].source).toBe('AI_ACCEPTED');
    expect(after.body[1].source).toBe('USER');
    expect(after.body[1].content).toBe('teh launch  is today ,really');
  });

  it('a stale suggestion cannot overwrite newer work, and AI_ACCEPTED needs a base version', async () => {
    const post = await createPost('first draft');
    const res = await http()
      .post(`/posts/${post.id}/ai`)
      .set(auth())
      .send({ operation: 'CORRECT' })
      .expect(200);
    await http()
      .patch(`/posts/${post.id}`)
      .set(auth())
      .send({ content: 'my newer edit' })
      .expect(200);
    await http()
      .patch(`/posts/${post.id}`)
      .set(auth())
      .send({
        content: res.body.result.text,
        baseVersionId: res.body.baseVersionId,
        source: 'AI_ACCEPTED',
      })
      .expect(409);
    await http()
      .patch(`/posts/${post.id}`)
      .set(auth())
      .send({ content: 'x', source: 'AI_ACCEPTED' })
      .expect(400);
  });

  it('adapts to a platform and reviews against its limit', async () => {
    const post = await createPost(`${'word '.repeat(80)}#a`, ['X']);
    const adapted = await http()
      .post(`/posts/${post.id}/ai`)
      .set(auth())
      .send({ operation: 'ADAPT', platform: 'X' })
      .expect(200);
    expect(adapted.body.result.text.length).toBeLessThanOrEqual(280);
    const review = await http()
      .post(`/posts/${post.id}/ai`)
      .set(auth())
      .send({ operation: 'REVIEW', platform: 'X' })
      .expect(200);
    expect(review.body.result.verdict).toBe('needs_changes');
  });

  it('works on Arabic drafts and refuses an empty draft', async () => {
    const post = await createPost('مرحبا  بكم ، في الاستوديو', ['TELEGRAM']);
    const res = await http()
      .post(`/posts/${post.id}/ai`)
      .set(auth())
      .send({ operation: 'CORRECT' })
      .expect(200);
    expect(res.body.language).toBe('ar');
    expect(res.body.result.text).toBe('مرحبا بكم، في الاستوديو');
    const empty = await createPost('');
    await http()
      .post(`/posts/${empty.id}/ai`)
      .set(auth())
      .send({ operation: 'CORRECT' })
      .expect(400);
  });
});
