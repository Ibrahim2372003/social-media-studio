import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { PrismaService } from '../prisma/prisma.service.js';
import { seedDemoContent } from './demo-content.js';
import { LoginDto, RegisterDto } from './dto.js';
import { SESSION_ROLE_DEMO, SESSION_ROLE_GUEST, type AuthenticatedUser } from './jwt-auth.guard.js';

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  /** Access token lifetime in seconds. */
  expiresIn: number;
}

/** What a demo or guest entry point hands back: tokens plus who they belong to. */
export interface SessionTokens extends AuthTokens {
  mode: 'demo' | 'guest';
  user: { id: string; email: string | null; name: string | null };
}

/** Demo and showcase accounts live on a domain nobody can register on. */
const DEMO_EMAIL_DOMAIN = 'demo.studio.local';
const SHOWCASE_EMAIL = `guest-showcase@${DEMO_EMAIL_DOMAIN}`;

/**
 * Starting a demo creates a user row and a screen of sample content, so it
 * is rate limited per address. In-memory is enough: one API process, and the
 * worst case after a restart is a fresh allowance.
 */
const DEMO_STARTS_PER_HOUR = 30;
const DEMO_WINDOW_MS = 60 * 60 * 1000;

/** Refresh tokens are stored as SHA-256 hashes, never in plaintext. */
export function hashRefreshToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

const INVALID_CREDENTIALS = 'Invalid email or password.';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  private readonly demoStarts = new Map<string, number[]>();

  async register(dto: RegisterDto): Promise<AuthTokens> {
    const email = dto.email.trim().toLowerCase();
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) {
      throw new ConflictException('An account with this email already exists.');
    }
    const passwordHash = await argon2.hash(dto.password);
    const user = await this.prisma.user.create({
      data: { email, passwordHash, name: dto.name },
    });
    return this.issueTokens(user.id);
  }

  async login(dto: LoginDto): Promise<AuthTokens> {
    const user = await this.prisma.user.findUnique({
      where: { email: dto.email.trim().toLowerCase() },
    });
    // One generic message for unknown email and wrong password so the
    // endpoint does not reveal which accounts exist.
    if (!user || !(await argon2.verify(user.passwordHash, dto.password))) {
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }
    return this.issueTokens(user.id);
  }

  /**
   * Rotation with reuse detection: a valid refresh token is exchanged once
   * for a new pair in the same family. Presenting an already-rotated or
   * revoked token means it leaked, so the whole family is revoked.
   */
  async refresh(rawRefreshToken: string): Promise<AuthTokens> {
    const stored = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: hashRefreshToken(rawRefreshToken) },
    });
    if (!stored) {
      throw new UnauthorizedException('Invalid refresh token.');
    }
    if (stored.rotatedAt || stored.revokedAt) {
      await this.revokeFamily(stored.familyId);
      throw new UnauthorizedException('Invalid refresh token.');
    }
    if (stored.expiresAt.getTime() <= Date.now()) {
      throw new UnauthorizedException('Refresh token expired.');
    }
    return this.issueTokens(stored.userId, stored.familyId, stored.id, stored.role ?? undefined);
  }

  /** Idempotent: logging out with an unknown token still succeeds. */
  async logout(rawRefreshToken: string): Promise<void> {
    const stored = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: hashRefreshToken(rawRefreshToken) },
    });
    if (stored && !stored.rotatedAt && !stored.revokedAt) {
      await this.prisma.refreshToken.update({
        where: { id: stored.id },
        data: { revokedAt: new Date() },
      });
    }
  }

  /**
   * "Try demo": a throwaway account for this one visitor, seeded with
   * sample content and signed in. It is an ordinary user row, so every
   * query already scoped to the token's user id keeps it isolated from
   * real accounts and from every other demo visitor.
   */
  async startDemo(ip: string): Promise<SessionTokens> {
    if (!this.allowDemoStart(ip)) {
      throw new HttpException(
        {
          error: 'rate_limited',
          message: 'Too many demo sessions from this address. Try again later.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const user = await this.prisma.user.create({
      data: {
        email: `demo-${randomUUID()}@${DEMO_EMAIL_DOMAIN}`,
        // Nobody knows this password: the account exists only for the
        // token handed back to the visitor who created it.
        passwordHash: await argon2.hash(randomBytes(24).toString('base64url')),
        name: 'Demo visitor',
        isDemo: true,
      },
    });
    await seedDemoContent(this.prisma, user.id);

    const tokens = await this.issueTokens(user.id, undefined, undefined, SESSION_ROLE_DEMO);
    return { ...tokens, mode: 'demo', user: { id: user.id, email: user.email, name: user.name } };
  }

  /** Guest: read-only tokens over the shared showcase account. */
  async startGuest(): Promise<SessionTokens> {
    const showcase = await this.ensureShowcaseAccount();
    const tokens = await this.issueTokens(showcase.id, undefined, undefined, SESSION_ROLE_GUEST);
    return { ...tokens, mode: 'guest', user: { id: showcase.id, email: null, name: 'Guest' } };
  }

  /** Leaving the demo removes the throwaway account and everything it owns. */
  async endDemo(user: AuthenticatedUser): Promise<{ deleted: boolean }> {
    if (user.role !== 'DEMO') {
      throw new ForbiddenException('Only a demo session can be closed this way.');
    }
    const record = await this.prisma.user.findUnique({ where: { id: user.id } });
    if (!record?.isDemo) return { deleted: false };
    // Refresh tokens, campaigns, posts, deliveries and media all cascade
    // from the user row.
    await this.prisma.user.delete({ where: { id: user.id } });
    return { deleted: true };
  }

  private async ensureShowcaseAccount() {
    const existing = await this.prisma.user.findUnique({ where: { email: SHOWCASE_EMAIL } });
    if (existing) return existing;

    try {
      const user = await this.prisma.user.create({
        data: {
          email: SHOWCASE_EMAIL,
          passwordHash: await argon2.hash(randomBytes(24).toString('base64url')),
          name: 'Guest showcase',
          isShowcase: true,
        },
      });
      await seedDemoContent(this.prisma, user.id);
      return user;
    } catch (err) {
      // Two guests arriving at once: the loser reads the row the winner
      // created instead of failing.
      if (typeof err === 'object' && err && (err as { code?: string }).code === 'P2002') {
        const user = await this.prisma.user.findUnique({ where: { email: SHOWCASE_EMAIL } });
        if (user) return user;
      }
      throw err;
    }
  }

  private allowDemoStart(ip: string): boolean {
    const now = Date.now();
    const recent = (this.demoStarts.get(ip) ?? []).filter((ts) => now - ts < DEMO_WINDOW_MS);
    if (recent.length >= DEMO_STARTS_PER_HOUR) {
      this.demoStarts.set(ip, recent);
      return false;
    }
    recent.push(now);
    this.demoStarts.set(ip, recent);
    // Keep the map from growing without bound on a long-lived process.
    if (this.demoStarts.size > 5000) {
      for (const [key, hits] of this.demoStarts) {
        if (hits.every((ts) => now - ts >= DEMO_WINDOW_MS)) this.demoStarts.delete(key);
      }
    }
    return true;
  }

  private async issueTokens(
    userId: string,
    familyId?: string,
    rotatingTokenId?: string,
    role?: string,
  ): Promise<AuthTokens> {
    const expiresIn = this.config.get<number>('JWT_ACCESS_TTL_SECONDS', 900);
    const accessToken = await this.jwt.signAsync(role ? { sub: userId, role } : { sub: userId });
    const refreshToken = randomBytes(48).toString('base64url');
    const ttlDays = this.config.get<number>('REFRESH_TOKEN_TTL_DAYS', 30);
    const record = await this.prisma.refreshToken.create({
      data: {
        tokenHash: hashRefreshToken(refreshToken),
        familyId: familyId ?? randomUUID(),
        userId,
        role: role ?? null,
        expiresAt: new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000),
      },
    });
    if (rotatingTokenId) {
      await this.prisma.refreshToken.update({
        where: { id: rotatingTokenId },
        data: { rotatedAt: new Date(), replacedById: record.id },
      });
    }
    return { accessToken, refreshToken, tokenType: 'Bearer', expiresIn };
  }

  private async revokeFamily(familyId: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}
