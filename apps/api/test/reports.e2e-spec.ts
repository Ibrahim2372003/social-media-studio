import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const describeDb = process.env.DATABASE_URL ? describe : describe.skip;

describeDb('Weekly report (database-backed e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let token: string;

  const http = () => request(app.getHttpServer());
  const auth = () => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    // No bot token in the test environment: sending must report that honestly.
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_CHAT_ID;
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
    await prisma.delivery.deleteMany();
    await prisma.post.deleteMany();
    await prisma.campaign.deleteMany();
    await prisma.refreshToken.deleteMany();
    await prisma.user.deleteMany();
    const res = await http()
      .post('/auth/register')
      .send({ email: `weekly-${Date.now()}@example.com`, password: 'weekly-test-password' })
      .expect(201);
    token = res.body.accessToken as string;
  });

  it('previews an empty week without sending anything', async () => {
    const res = await http().get('/reports/weekly').set(auth()).expect(200);
    expect(res.body.text).toContain('Posts written: 0');
    expect(res.body.text).toContain('Weekly summary');
  });

  it('counts posts written this week', async () => {
    await http()
      .post('/posts')
      .set(auth())
      .send({ content: 'First post of the week', targetPlatforms: ['X'] })
      .expect(201);
    const res = await http().get('/reports/weekly').set(auth()).expect(200);
    expect(res.body.text).toContain('Posts written: 1');
  });

  it('reports a missing Telegram setup instead of pretending it sent', async () => {
    const res = await http().post('/reports/weekly').set(auth()).expect(200);
    expect(res.body.sent).toBe(false);
    expect(res.body.message).toContain('Telegram is not set up');
    expect(res.body.text).toContain('Weekly summary');
  });

  it('keeps one user out of another report', async () => {
    await http()
      .post('/posts')
      .set(auth())
      .send({ content: 'Only mine', targetPlatforms: ['X'] })
      .expect(201);
    const other = await http()
      .post('/auth/register')
      .send({ email: `weekly-other-${Date.now()}@example.com`, password: 'weekly-test-password' })
      .expect(201);
    const res = await http()
      .get('/reports/weekly')
      .set({ Authorization: `Bearer ${other.body.accessToken}` })
      .expect(200);
    expect(res.body.text).toContain('Posts written: 0');
  });
});
