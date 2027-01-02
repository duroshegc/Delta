import { ObjectId } from "mongodb";
import { getDatabase } from "../config/database";
import { getRedis } from "../config/redis";
import { AccountService } from "./account-service";
import { rememberSignIn } from "./sign-ins";
import { KnownPeopleService } from "./known-people";
import { SafetyService } from "./safety-service";
import { WalletService } from "./wallet-service";
import { logger } from "../config/logger";
import {
  generateTokenPair,
  verifyRefreshToken,
  type TokenPayload,
  type TokenPair,
} from "./jwt";
import { hashPassword, verifyPassword } from "./password";
import { requireRealEmail } from "./email-guard";
import {
  sendEmailChangedEmail,
  sendVerificationEmail,
  sendPasswordResetEmail,
  sendWelcomeEmail,
} from "./email";
import { MemberCareService } from "./member-care-service";
import {
  AccountClosedError,
  AuthenticationError,
  ConflictError,
  ExternalServiceError,
  NotFoundError,
} from "../utils/errors";
import crypto from "crypto";

/**
 * Authentication service
 *
 * Handles:
 * - User registration and login
 * - Token generation and refresh with rotation
 * - Email verification
 * - Password reset
 * - Session management
 */

export interface SignupData {
  email: string;
  password: string;
  name?: string;
  phoneId?: string;
  /** Where the request came from */
  ip?: string;
}

export interface SigninData {
  email: string;
  password: string;
  phoneId?: string;
  /** Where the request came from */
  ip?: string;
}

export interface AuthResult {
  /** This sign-in ended a break. */
  resumed?: boolean;
  user: {
    id: string;
    email: string;
    name?: string;
    emailVerified: boolean;
    role: string;
  };
  tokens: TokenPair;
  session: {
    id: string;
    expiresAt: Date;
  };
}

/**
 * Register a new user
 */
export async function signup(data: SignupData): Promise<AuthResult> {
  const db = getDatabase();

  // Check if user already exists
  const existingUser = await db.collection("users").findOne({
    email: data.email.toLowerCase(),
  });

  if (existingUser) {
    throw new ConflictError("Email already registered");
  }
  await requireRealEmail(data.email);

  // Hash password
  const passwordHash = await hashPassword(data.password);

  // Create user
  const now = new Date();
  const userId = new ObjectId();

  const user = {
    _id: userId,
    email: data.email.toLowerCase(),
    name: data.name,
    passwordHash,
    emailVerified: false,
    status: "active",
    role: "user",
    createdAt: now,
    updatedAt: now,
  };

  await db.collection("users").insertOne(user);
  // Opens the wallet with the welcome delts and starts the weekly allowance.
  await new WalletService(db).ensureWallet(userId);
  await new KnownPeopleService(db).setEmail(userId, user.email);

  logger.info(
    { userId: userId.toString(), email: data.email },
    "User registered",
  );

  // Send verification email (don't wait for it)
  sendConfirmation(userId, data.email, data.name).catch(
    (error) => {
      logger.error(
        { error, userId: userId.toString() },
        "Failed to send verification email",
      );
    },
  );

  // Create session and generate tokens
  const session = await createSession(userId.toString(), data.email, user.role);
  await rememberPhone(userId, data.phoneId);
  await rememberSignIn(db, userId, data.ip);

  return {
    user: {
      id: userId.toString(),
      email: user.email,
      name: user.name,
      emailVerified: user.emailVerified,
      role: user.role,
    },
    tokens: session.tokens,
    session: {
      id: session.id,
      expiresAt: session.expiresAt,
    },
  };
}

/** Nobody is kept out because this failed. The next renewal tries again. */
async function rememberPhone(userId: ObjectId, phoneId?: string): Promise<void> {
  if (!phoneId) return;
  try {
    await new SafetyService(getDatabase()).signedInOn(userId, phoneId);
  } catch (error) {
    logger.warn({ error, userId: userId.toString() }, "Could not remember the phone");
  }
}

/** Sends the link that confirms an address. An earlier link stops working. */
async function sendConfirmation(userId: ObjectId, email: string, name?: string): Promise<boolean> {
  const token = await new AccountService(getDatabase()).createConfirmation(userId);
  return sendVerificationEmail(email, token, name);
}

export async function resendConfirmation(userId: string): Promise<void> {
  const user = await getDatabase().collection("users").findOne({ _id: new ObjectId(userId) });
  if (!user) throw new NotFoundError("User not found");
  if (user.emailVerified) throw new ConflictError("Your email is already confirmed");
  if (!(await sendConfirmation(user._id, user.email, user.name))) {
    throw new ExternalServiceError("Email", "Could not send the email. Try again later.");
  }
}

/** For people who cannot sign in: their password proves who they are. */
export async function appealWithPassword(
  email: string,
  password: string,
  message: string,
): Promise<void> {
  const db = getDatabase();
  const user = await db.collection("users").findOne({ email: email.toLowerCase() });
  if (!user?.passwordHash || !(await verifyPassword(password, user.passwordHash))) {
    throw new AuthenticationError("Invalid email or password");
  }
  await new MemberCareService(db).appeal(user._id, message);
}

/**
 * Sign in an existing user
 */
export async function signin(data: SigninData): Promise<AuthResult> {
  const db = getDatabase();

  // Find user
  const user = await db.collection("users").findOne({
    email: data.email.toLowerCase(),
  });

  if (!user) {
    throw new AuthenticationError("Invalid email or password");
  }

  if (user.status === "deleted" || !user.passwordHash) {
    throw new AuthenticationError("Invalid email or password");
  }

  // Verify password
  const isValidPassword = await verifyPassword(
    data.password,
    user.passwordHash,
  );

  if (!isValidPassword) {
    throw new AuthenticationError("Invalid email or password");
  }

  // Only told to someone who knows the password.
  if (user.status === "banned" || user.status === "suspended") {
    throw new AccountClosedError(user.status);
  }

  logger.info(
    { userId: user._id.toString(), email: data.email },
    "User signed in",
  );

  // Create session and generate tokens
  const session = await createSession(
    user._id.toString(),
    user.email,
    user.role,
  );
  await rememberPhone(user._id, data.phoneId);
  await rememberSignIn(db, user._id, data.ip);
  const resumed = await new AccountService(db).resume(user._id);

  return {
    resumed,
    user: {
      id: user._id.toString(),
      email: user.email,
      name: user.name,
      emailVerified: user.emailVerified || false,
      role: user.role || "user",
    },
    tokens: session.tokens,
    session: {
      id: session.id,
      expiresAt: session.expiresAt,
    },
  };
}

/**
 * Create a new session for a user
 */
async function createSession(
  userId: string,
  email: string,
  role?: string,
): Promise<{
  id: string;
  tokens: TokenPair;
  expiresAt: Date;
}> {
  const db = getDatabase();
  const sessionId = new ObjectId();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000); // 7 days

  // Generate tokens
  const payload: TokenPayload = {
    userId,
    email,
    role,
    sessionId: sessionId.toString(),
  };

  const tokens = generateTokenPair(payload);

  // Store session in MongoDB
  await db.collection("sessions").insertOne({
    _id: sessionId,
    userId: new ObjectId(userId),
    token: tokens.accessToken,
    refreshTokenId: tokens.refreshToken.substring(0, 32), // Store token prefix for tracking
    expiresAt,
    createdAt: now,
    updatedAt: now,
    lastActivityAt: now,
  });

  // Store refresh token in Redis for fast lookup (with rotation tracking)
  const redis = getRedis();
  await redis.setex(
    `refresh_token:${sessionId.toString()}`,
    7 * 24 * 60 * 60, // 7 days in seconds
    tokens.refreshToken,
  );

  logger.debug({ userId, sessionId: sessionId.toString() }, "Session created");

  return {
    id: sessionId.toString(),
    tokens,
    expiresAt,
  };
}

/** How long a just-replaced refresh token is still accepted. */
const REFRESH_RETRY_SECONDS = 60;

/**
 * Refresh access token using refresh token (with rotation)
 */
export async function refreshAccessToken(
  refreshToken: string,
  phoneId?: string,
): Promise<TokenPair> {
  const db = getDatabase();

  // Verify refresh token
  const decoded = verifyRefreshToken(refreshToken);

  if (!decoded.sessionId) {
    throw new AuthenticationError("Invalid refresh token");
  }

  // Check if session exists and is valid
  const session = await db.collection("sessions").findOne({
    _id: new ObjectId(decoded.sessionId),
    userId: new ObjectId(decoded.userId),
    expiresAt: { $gt: new Date() },
  });

  if (!session) {
    throw new AuthenticationError("Session expired or invalid");
  }

  // Verify refresh token in Redis (rotation check)
  const redis = getRedis();
  const storedToken = await redis.get(`refresh_token:${decoded.sessionId}`);

  // The app may have been closed, or lost its connection, before it could save
  // the last rotation. Give it the current token again instead of treating the
  // retry as theft, which signs the person out everywhere.
  const previousToken = await redis.get(`refresh_token_previous:${decoded.sessionId}`);
  const isRetry =
    storedToken !== refreshToken &&
    typeof storedToken === "string" &&
    previousToken === refreshToken;

  if (storedToken !== refreshToken && !isRetry) {
    // Token has been rotated or is invalid - possible token theft
    logger.warn(
      { userId: decoded.userId, sessionId: decoded.sessionId },
      "Refresh token mismatch - possible token theft",
    );

    // Invalidate all sessions for this user as a security measure
    await revokeAllUserSessions(decoded.userId);

    throw new AuthenticationError(
      "Invalid refresh token - all sessions revoked",
    );
  }

  await rememberPhone(session.userId, phoneId);

  // Generate new token pair (rotation)
  const payload: TokenPayload = {
    userId: decoded.userId,
    email: decoded.email,
    role: decoded.role,
    sessionId: decoded.sessionId,
  };

  const newTokens = generateTokenPair(payload);

  if (isRetry) {
    return { ...newTokens, refreshToken: storedToken };
  }

  await redis.setex(
    `refresh_token_previous:${decoded.sessionId}`,
    REFRESH_RETRY_SECONDS,
    refreshToken,
  );

  // Update refresh token in Redis (rotation)
  await redis.setex(
    `refresh_token:${decoded.sessionId}`,
    7 * 24 * 60 * 60, // 7 days
    newTokens.refreshToken,
  );

  // Update session last activity
  await db.collection("sessions").updateOne(
    { _id: new ObjectId(decoded.sessionId) },
    {
      $set: {
        lastActivityAt: new Date(),
        refreshTokenId: newTokens.refreshToken.substring(0, 32),
      },
    },
  );

  logger.debug(
    { userId: decoded.userId, sessionId: decoded.sessionId },
    "Access token refreshed with rotation",
  );

  return newTokens;
}

/**
 * Sign out a user (revoke session)
 */
export async function signout(sessionId: string): Promise<void> {
  const db = getDatabase();

  // Delete session from MongoDB
  await db.collection("sessions").deleteOne({
    _id: new ObjectId(sessionId),
  });

  // Delete refresh token from Redis
  const redis = getRedis();
  await redis.del(`refresh_token:${sessionId}`);

  logger.info({ sessionId }, "User signed out");
}

/**
 * Revoke all sessions for a user
 */
export async function revokeAllUserSessions(userId: string): Promise<void> {
  const db = getDatabase();

  // Get all sessions for user
  const sessions = await db
    .collection("sessions")
    .find({ userId: new ObjectId(userId) })
    .toArray();

  // Delete all sessions
  await db.collection("sessions").deleteMany({
    userId: new ObjectId(userId),
  });

  // Delete all refresh tokens from Redis
  const redis = getRedis();
  const deletePromises = sessions.map((session) =>
    redis.del(`refresh_token:${session._id.toString()}`),
  );

  await Promise.all(deletePromises);

  logger.info(
    { userId, sessionCount: sessions.length },
    "All user sessions revoked",
  );
}

/**
 * Verify email with token
 */
export async function verifyEmail(token: string): Promise<void> {
  const db = getDatabase();

  const change = await new AccountService(db).confirmEmailChange(token);
  if (change) {
    sendEmailChangedEmail(change.oldEmail).catch(() => undefined);
    return;
  }

  // Find verification token
  const verificationToken = await db.collection("verification_tokens").findOne({
    token,
    type: "email_verification",
    expiresAt: { $gt: new Date() },
  });

  if (!verificationToken) {
    throw new NotFoundError("Invalid or expired verification token");
  }

  // Update user
  const result = await db.collection("users").updateOne(
    // Not for suspended or banned accounts: an old link must not reopen them.
    { _id: verificationToken.userId, status: { $in: ["active", "verified"] } },
    {
      $set: {
        emailVerified: true,
        status: "verified",
        updatedAt: new Date(),
      },
    },
  );

  if (result.matchedCount === 0) {
    throw new NotFoundError("User not found");
  }

  // Delete verification token
  await db.collection("verification_tokens").deleteOne({
    _id: verificationToken._id,
  });

  // Get user for welcome email
  const user = await db.collection("users").findOne({
    _id: verificationToken.userId,
  });

  if (user) {
    // Send welcome email (don't wait for it)
    sendWelcomeEmail(user.email, user.name || "").catch((error) => {
      logger.error(
        { error, userId: user._id.toString() },
        "Failed to send welcome email",
      );
    });
  }

  logger.info(
    { userId: verificationToken.userId.toString() },
    "Email verified",
  );
}

/**
 * Request password reset
 */
export async function requestPasswordReset(email: string): Promise<void> {
  const db = getDatabase();

  // Find user (but don't reveal if user exists)
  const user = await db.collection("users").findOne({
    email: email.toLowerCase(),
  });

  if (!user) {
    // Don't reveal that user doesn't exist
    logger.info({ email }, "Password reset requested for non-existent user");
    return;
  }

  // Generate reset token
  const resetToken = crypto.randomBytes(32).toString("hex");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 60 * 60 * 1000); // 1 hour

  // Store reset token
  await db.collection("verification_tokens").insertOne({
    _id: new ObjectId(),
    userId: user._id,
    token: resetToken,
    type: "password_reset",
    expiresAt,
    createdAt: now,
  });

  // Send reset email (don't wait for it)
  sendPasswordResetEmail(email, resetToken, user.name).catch((error) => {
    logger.error(
      { error, userId: user._id.toString() },
      "Failed to send password reset email",
    );
  });

  logger.info(
    { userId: user._id.toString(), email },
    "Password reset requested",
  );
}

/**
 * Reset password with token
 */
export async function resetPassword(
  token: string,
  newPassword: string,
): Promise<void> {
  const db = getDatabase();

  // Find reset token
  const resetToken = await db.collection("verification_tokens").findOne({
    token,
    type: "password_reset",
    expiresAt: { $gt: new Date() },
  });

  if (!resetToken) {
    throw new NotFoundError("Invalid or expired reset token");
  }

  // Hash new password
  const passwordHash = await hashPassword(newPassword);

  // Update user password
  const result = await db.collection("users").updateOne(
    { _id: resetToken.userId },
    {
      $set: {
        passwordHash,
        updatedAt: new Date(),
      },
    },
  );

  if (result.matchedCount === 0) {
    throw new NotFoundError("User not found");
  }

  // Delete reset token
  await db.collection("verification_tokens").deleteOne({
    _id: resetToken._id,
  });

  // Revoke all existing sessions for security
  await revokeAllUserSessions(resetToken.userId.toString());

  logger.info(
    { userId: resetToken.userId.toString() },
    "Password reset successful",
  );
}

// Made with Bob
