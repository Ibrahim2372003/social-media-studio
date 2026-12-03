import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const describeDb = process.env.DATABASE_URL ? describe : describe.skip;

/** 1x1 transparent PNG. */
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

describeDb('Post media (database-backed e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let token: string;
  let otherToken: string;
  let postId: string;

  const http = () => request(app.getHttpServer());
  const auth = (t = token) => ({ Authorization: `Bearer ${t}` });

  async function register(email: string): Promise<string> {
    const res = await http()
      .post('/auth/register')
      .send({ email, password: 'media-test-password' })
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
    await prisma.postMedia.deleteMany();
    await prisma.delivery.deleteMany();
    await prisma.post.deleteMany();
    await prisma.campaign.deleteMany();
    await prisma.refreshToken.deleteMany();
    await prisma.user.deleteMany();
    token = await register(`media-${Date.now()}@example.com`);
    otherToken = await register(`media-other-${Date.now()}@example.com`);
    const post = await http()
      .post('/posts')
      .set(auth())
      .send({ content: 'Post with a picture', targetPlatforms: ['X'] })
      .expect(201);
    postId = post.body.id as string;
  });

  it('attaches an image and returns it on the post', async () => {
    const uploaded = await http()
      .post(`/posts/${postId}/media`)
      .set(auth())
      .send({ filename: 'pixel.png', contentType: 'image/png', data: PNG_BASE64 })
      .expect(201);
    expect(uploaded.body.url).toContain('mock.invalid');
    expect(uploaded.body.bytes).toBeGreaterThan(0);
    expect(uploaded.body.mock).toBe(true);

    const post = await http().get(`/posts/${postId}`).set(auth()).expect(200);
    expect(post.body.media).toHaveLength(1);
    expect(post.body.media[0].filename).toBe('pixel.png');
  });

  it('rejects a type that is not an image', async () => {
    const res = await http()
      .post(`/posts/${postId}/media`)
      .set(auth())
      .send({ filename: 'notes.pdf', contentType: 'application/pdf', data: PNG_BASE64 })
      .expect(400);
    expect(res.body.message).toContain('image/png');
  });

  it('rejects an empty payload', async () => {
    await http()
      .post(`/posts/${postId}/media`)
      .set(auth())
      .send({ filename: 'empty.png', contentType: 'image/png', data: '' })
      .expect(400);
  });

  it('keeps another user out of the post', async () => {
    await http()
      .post(`/posts/${postId}/media`)
      .set(auth(otherToken))
      .send({ filename: 'pixel.png', contentType: 'image/png', data: PNG_BASE64 })
      .expect(404);
  });

  it('deletes an attachment', async () => {
    const uploaded = await http()
      .post(`/posts/${postId}/media`)
      .set(auth())
      .send({ filename: 'pixel.png', contentType: 'image/png', data: PNG_BASE64 })
      .expect(201);
    await http().delete(`/posts/${postId}/media/${uploaded.body.id}`).set(auth()).expect(200);
    const post = await http().get(`/posts/${postId}`).set(auth()).expect(200);
    expect(post.body.media).toHaveLength(0);
  });
});
