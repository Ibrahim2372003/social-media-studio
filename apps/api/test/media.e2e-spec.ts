import { Test } from '@nestjs/testing';
import { ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const describeDb = process.env.DATABASE_URL ? describe : describe.skip;

/** 1x1 transparent PNG. */
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

describeDb('Post media (database-backed e2e)', () => {
  let app: NestExpressApplication;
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
    app = moduleRef.createNestApplication<NestExpressApplication>();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    // Mirrors main.ts: the base64 route still travels in a JSON body.
    app.useBodyParser('json', { limit: '14mb' });
    app.useBodyParser('urlencoded', { limit: '14mb', extended: true });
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

  it('accepts an upload larger than the default 100 KB body limit', async () => {
    // A 300 KB image is about 400 KB of base64: over Express's 100 KB default, well
    // under the 10 MB the service allows. This is the size a phone photo reaches.
    const big = Buffer.alloc(300 * 1024, 7).toString('base64');
    const uploaded = await http()
      .post(`/posts/${postId}/media`)
      .set(auth())
      .send({ filename: 'photo.png', contentType: 'image/png', data: big })
      .expect(201);
    expect(uploaded.body.bytes).toBe(300 * 1024);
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

  it('signs a direct upload scoped to the post owner', async () => {
    const me = await http().get('/auth/me').set(auth()).expect(200);
    const signed = await http().post(`/posts/${postId}/media/signature`).set(auth()).expect(201);
    expect(signed.body.uploadUrl).toContain('/image/upload');
    expect(signed.body.folder).toBe(`mock/${me.body.id}`);
    expect(signed.body.maxBytes).toBe(10 * 1024 * 1024);
    expect(signed.body.allowedTypes).toContain('image/png');
    expect(signed.body.signature).toBeTruthy();
  });

  it('records a direct upload without receiving the bytes', async () => {
    const me = await http().get('/auth/me').set(auth()).expect(200);
    const url = `https://mock.invalid/media/${me.body.id}/abc123.png`;
    const media = await http()
      .post(`/posts/${postId}/media/register`)
      .set(auth())
      .send({
        publicId: `mock/${me.body.id}/abc123`,
        url,
        contentType: 'image/png',
        filename: 'photo.png',
        bytes: 2048,
      })
      .expect(201);
    expect(media.body.url).toBe(url);
    expect(media.body.bytes).toBe(2048);
    const post = await http().get(`/posts/${postId}`).set(auth()).expect(200);
    expect(post.body.media).toHaveLength(1);
    expect(post.body.media[0].filename).toBe('photo.png');
  });

  it('rejects a direct upload that is not ours', async () => {
    const res = await http()
      .post(`/posts/${postId}/media/register`)
      .set(auth())
      .send({
        publicId: 'someone-else/photo',
        url: 'https://example.com/photo.png',
        contentType: 'image/png',
        filename: 'photo.png',
        bytes: 2048,
      })
      .expect(400);
    expect(res.body.message).toContain('not one of this account');
  });

  it('rejects a direct upload over the image cap', async () => {
    const me = await http().get('/auth/me').set(auth()).expect(200);
    const res = await http()
      .post(`/posts/${postId}/media/register`)
      .set(auth())
      .send({
        publicId: `mock/${me.body.id}/big`,
        url: `https://mock.invalid/media/${me.body.id}/big.png`,
        contentType: 'image/png',
        filename: 'big.png',
        bytes: 11 * 1024 * 1024,
      })
      .expect(400);
    expect(res.body.message).toContain('10 MB');
  });

  it('records a video with its duration and kind', async () => {
    const me = await http().get('/auth/me').set(auth()).expect(200);
    const media = await http()
      .post(`/posts/${postId}/media/register`)
      .set(auth())
      .send({
        publicId: `mock/${me.body.id}/clip`,
        url: `https://mock.invalid/media/${me.body.id}/clip.mp4`,
        contentType: 'video/mp4',
        filename: 'clip.mp4',
        bytes: 5 * 1024 * 1024,
        durationSeconds: 42,
      })
      .expect(201);
    expect(media.body.kind).toBe('VIDEO');
    expect(media.body.durationSeconds).toBe(42);
  });

  it('refuses a video longer than 15 minutes', async () => {
    const me = await http().get('/auth/me').set(auth()).expect(200);
    const res = await http()
      .post(`/posts/${postId}/media/register`)
      .set(auth())
      .send({
        publicId: `mock/${me.body.id}/long`,
        url: `https://mock.invalid/media/${me.body.id}/long.mp4`,
        contentType: 'video/mp4',
        filename: 'long.mp4',
        bytes: 1024,
        durationSeconds: 20 * 60,
      })
      .expect(400);
    expect(res.body.message).toContain('15 minutes');
  });

  it('keeps another user out of the signature', async () => {
    await http().post(`/posts/${postId}/media/signature`).set(auth(otherToken)).expect(404);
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
