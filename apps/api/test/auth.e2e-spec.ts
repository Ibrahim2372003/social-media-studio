import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

/**
 * Runs only when DATABASE_URL points at a database with the migrations
 * applied (CI provides both). Locally: `npm run infra:up`, `npm run
 * db:migrate`, then `DATABASE_URL=... npm test`.
 */
const describeDb = process.env.DATABASE_URL ? describe : describe.skip;

describeDb('Auth (database-backed e2e)', () => {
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

  const password = 'phase2-test-password';

  async function registerUser(email = 'user@example.com') {
    const res = await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email, password, name: 'Test User' })
      .expect(201);
    return res.body as { accessToken: string; refreshToken: string };
  }

  it('registers, logs in and reads the own profile', async () => {
    const { accessToken } = await registerUser();

    const login = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'user@example.com', password })
      .expect(200);
    expect(login.body.accessToken).toBeTruthy();

    const me = await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    expect(me.body.email).toBe('user@example.com');
    expect(me.body.passwordHash).toBeUndefined();
  });

  it('rejects duplicate registration and bad credentials with the right status', async () => {
    await registerUser();
    await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email: 'user@example.com', password })
      .expect(409);
    await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'user@example.com', password: 'wrong-password' })
      .expect(401);
    await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'nobody@example.com', password })
      .expect(401);
  });

  it('validates input and rejects short passwords', async () => {
    await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email: 'not-an-email', password: 'short' })
      .expect(400);
  });

  it('requires a bearer token for /auth/me', async () => {
    await request(app.getHttpServer()).get('/auth/me').expect(401);
  });

  it('rotates refresh tokens and kills the family on reuse', async () => {
    const { refreshToken } = await registerUser();

    const rotated = await request(app.getHttpServer())
      .post('/auth/refresh')
      .send({ refreshToken })
      .expect(200);
    const newRefreshToken = rotated.body.refreshToken as string;
    expect(newRefreshToken).not.toBe(refreshToken);

    // Reusing the old token must fail and revoke the whole family,
    // which also invalidates the freshly rotated token.
    await request(app.getHttpServer()).post('/auth/refresh').send({ refreshToken }).expect(401);
    await request(app.getHttpServer())
      .post('/auth/refresh')
      .send({ refreshToken: newRefreshToken })
      .expect(401);
  });

  it('logout revokes the refresh token', async () => {
    const { refreshToken } = await registerUser();
    await request(app.getHttpServer()).post('/auth/logout').send({ refreshToken }).expect(204);
    await request(app.getHttpServer()).post('/auth/refresh').send({ refreshToken }).expect(401);
    // Idempotent: logging out again still returns 204.
    await request(app.getHttpServer()).post('/auth/logout').send({ refreshToken }).expect(204);
  });
});
