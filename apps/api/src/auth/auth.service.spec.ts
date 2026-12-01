import { jest } from '@jest/globals';
import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { AuthService, hashRefreshToken } from './auth.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

const config = {
  get: (key: string, fallback?: unknown) =>
    ({ JWT_ACCESS_TTL_SECONDS: 900, REFRESH_TOKEN_TTL_DAYS: 30 })[key] ?? fallback,
} as ConfigService;

const jwt = new JwtService({ secret: 'unit-test-secret' });

function mockPrisma() {
  return {
    user: { findUnique: jest.fn(), create: jest.fn() },
    refreshToken: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
  } as unknown as PrismaService & {
    user: { findUnique: jest.Mock; create: jest.Mock };
    refreshToken: {
      findUnique: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
    };
  };
}

function futureDate(): Date {
  return new Date(Date.now() + 60 * 60 * 1000);
}

describe('AuthService', () => {
  let prisma: ReturnType<typeof mockPrisma>;
  let auth: AuthService;

  beforeEach(() => {
    prisma = mockPrisma();
    auth = new AuthService(prisma, jwt, config);
  });

  describe('register', () => {
    it('hashes the password and returns a token pair', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue({ id: 'user-1' });
      prisma.refreshToken.create.mockResolvedValue({ id: 'rt-1' });

      const tokens = await auth.register({
        email: '  New@Example.com ',
        password: 'correct horse battery',
        name: 'New User',
      });

      const createData = prisma.user.create.mock.calls[0][0].data;
      expect(createData.email).toBe('new@example.com');
      expect(createData.passwordHash).not.toContain('correct horse battery');
      expect(await argon2.verify(createData.passwordHash, 'correct horse battery')).toBe(true);
      expect(tokens.tokenType).toBe('Bearer');
      expect(tokens.expiresIn).toBe(900);
      await expect(jwt.verifyAsync(tokens.accessToken)).resolves.toMatchObject({ sub: 'user-1' });
      // Only the hash of the refresh token is stored.
      expect(prisma.refreshToken.create.mock.calls[0][0].data.tokenHash).toBe(
        hashRefreshToken(tokens.refreshToken),
      );
    });

    it('rejects a duplicate email with 409', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'existing' });
      await expect(
        auth.register({ email: 'taken@example.com', password: 'password123' }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.user.create).not.toHaveBeenCalled();
    });
  });

  describe('login', () => {
    it('returns tokens for valid credentials', async () => {
      const passwordHash = await argon2.hash('secret-password');
      prisma.user.findUnique.mockResolvedValue({ id: 'user-1', passwordHash });
      prisma.refreshToken.create.mockResolvedValue({ id: 'rt-1' });

      const tokens = await auth.login({ email: 'a@b.com', password: 'secret-password' });
      await expect(jwt.verifyAsync(tokens.accessToken)).resolves.toMatchObject({ sub: 'user-1' });
    });

    it('uses one generic error for unknown email and wrong password', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      const unknownEmail = await auth
        .login({ email: 'no@user.com', password: 'x' })
        .catch((e: UnauthorizedException) => e.message);

      const passwordHash = await argon2.hash('right-password');
      prisma.user.findUnique.mockResolvedValue({ id: 'user-1', passwordHash });
      const wrongPassword = await auth
        .login({ email: 'a@b.com', password: 'wrong-password' })
        .catch((e: UnauthorizedException) => e.message);

      expect(unknownEmail).toBe(wrongPassword);
    });
  });

  describe('refresh rotation', () => {
    const rotatedRecord = {
      id: 'rt-old',
      userId: 'user-1',
      familyId: 'family-1',
      expiresAt: futureDate(),
      rotatedAt: null,
      revokedAt: null,
    };

    it('rotates a valid token and links the old one to its replacement', async () => {
      prisma.refreshToken.findUnique.mockResolvedValue({ ...rotatedRecord });
      prisma.refreshToken.create.mockResolvedValue({ id: 'rt-new' });

      const tokens = await auth.refresh('raw-token');

      expect(prisma.refreshToken.create.mock.calls[0][0].data.familyId).toBe('family-1');
      expect(prisma.refreshToken.update).toHaveBeenCalledWith({
        where: { id: 'rt-old' },
        data: expect.objectContaining({ replacedById: 'rt-new' }),
      });
      expect(tokens.refreshToken).toBeTruthy();
    });

    it('revokes the whole family when an already-rotated token is reused', async () => {
      prisma.refreshToken.findUnique.mockResolvedValue({
        ...rotatedRecord,
        rotatedAt: new Date(),
      });

      await expect(auth.refresh('reused-token')).rejects.toBeInstanceOf(UnauthorizedException);
      expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { familyId: 'family-1', revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      });
      expect(prisma.refreshToken.create).not.toHaveBeenCalled();
    });

    it('revokes the whole family when a revoked token is presented', async () => {
      prisma.refreshToken.findUnique.mockResolvedValue({
        ...rotatedRecord,
        revokedAt: new Date(),
      });
      await expect(auth.refresh('revoked-token')).rejects.toBeInstanceOf(UnauthorizedException);
      expect(prisma.refreshToken.updateMany).toHaveBeenCalled();
    });

    it('rejects unknown and expired tokens without touching the family', async () => {
      prisma.refreshToken.findUnique.mockResolvedValue(null);
      await expect(auth.refresh('nope')).rejects.toBeInstanceOf(UnauthorizedException);

      prisma.refreshToken.findUnique.mockResolvedValue({
        ...rotatedRecord,
        expiresAt: new Date(Date.now() - 1000),
      });
      await expect(auth.refresh('expired')).rejects.toBeInstanceOf(UnauthorizedException);
      expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('logout', () => {
    it('revokes an active token and is idempotent for unknown ones', async () => {
      prisma.refreshToken.findUnique.mockResolvedValue({
        id: 'rt-1',
        rotatedAt: null,
        revokedAt: null,
      });
      await auth.logout('raw-token');
      expect(prisma.refreshToken.update).toHaveBeenCalledWith({
        where: { id: 'rt-1' },
        data: { revokedAt: expect.any(Date) },
      });

      prisma.refreshToken.findUnique.mockResolvedValue(null);
      await expect(auth.logout('unknown')).resolves.toBeUndefined();
    });
  });
});
