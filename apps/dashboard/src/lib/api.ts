import type {
  AdminAccount,
  AdminDataset,
  AdminReport,
  AdminRole,
  AdminUser,
  Analytics,
  AuditLog,
  HistoryEntry,
  LiveSession,
  MediaReviewItem,
  ModerationCase,
  TrustScoreRecord,
  WalletSummary,
} from "@/types/admin";
import { mockAnalytics, mockDashboardData, mockReports, mockSessions, mockUsers } from "./mock-data";

const emptyAnalytics: Analytics = {
  growth: {
    users: 0,
    profiles: 0,
    dau: 0,
    wau: 0,
    mau: 0,
    signupsToday: 0,
    signupsWeek: 0,
    profileCompletionRate: 0,
    verificationRate: 0,
    retentionD1: 0,
    retentionD7: 0,
    retentionD30: 0,
    churnRate: 0,
    regions: [],
  },
  datingFunnel: {
    profilesViewed: 0,
    likes: 0,
    matches: 0,
    chatsStarted: 0,
    replies: 0,
    videoDateConversion: 0,
    likeRate: 0,
    matchRate: 0,
    replyRate: 0,
    dropoff: [],
  },
  liveMatchFunnel: {
    tickets: 0,
    poolEntries: 0,
    sessions: 0,
    activeSessions: 0,
    averageWaitSeconds: 0,
    matchSuccessRate: 0,
    joinFailureRate: 0,
    averageDurationSeconds: 0,
    skipRate: 0,
    postCallMatchRate: 0,
    reportRate: 0,
  },
  revenue: {
    today: 0,
    week: 0,
    month: 0,
    year: 0,
    completedTransactions: 0,
    purchasedTokens: 0,
    circulationIssued: 0,
    circulationSpent: 0,
    circulationReserved: 0,
    purchaseConversionRate: 0,
    refundRate: 0,
    failedPaymentRate: 0,
    chargebackRate: 0,
    byRegion: [],
    byPackage: [],
    topSpenders: [],
    usagePatterns: [],
  },
  safety: {
    reports: 0,
    openReports: 0,
    safetyAlerts: 0,
    reportsPerThousandUsers: 0,
    reportsPerThousandSessions: 0,
    repeatOffenders: 0,
    banRate: 0,
    falsePositiveRate: 0,
    categoryBreakdown: [],
    moderatorPerformance: [],
  },
  operational: {
    apiLatencyP50: 0,
    apiLatencyP95: 0,
    apiLatencyP99: 0,
    errorRate: 0,
    workerLagSeconds: 0,
    redisQueueDepth: 0,
    mongoSlowQueries: 0,
    liveKitRoomFailures: 0,
    webhookRetryRate: 0,
    endpointErrors: [],
  },
  topInterests: [],
};

const emptyDataset: AdminDataset = {
  analytics: emptyAnalytics,
  trends: [],
  users: [],
  reports: [],
  cases: [],
  sessions: [],
  media: [],
  trustScores: [],
  wallets: [],
  auditLogs: [],
  adminAccounts: [],
  monitoring: { poolDepths: [], workers: [], api: [], alerts: [] },
  settings: {
    featureFlags: [],
    rateLimits: [],
    tokenPricing: [],
    moderationPolicies: [],
    poolExpansionRules: [],
    trustThresholds: [],
    notificationTemplates: [],
  },
};

type ApiEnvelope<T> = {
  success: boolean;
  data: T;
  message?: string;
  error?: string;
};

type SignInResponse = {
  user: {
    id?: string;
    email: string;
    role?: string;
  };
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
};

type RefreshResponse = {
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
};

type BackendUser = Omit<Partial<AdminUser>, "restrictions" | "status"> & {
  id: string;
  email: string;
  status?: AdminUser["status"] | "verified";
  restrictions?: BackendRestrictions;
};

type BackendRestrictions = {
  canLiveMatch: boolean;
  canMessage: boolean;
  canLike: boolean;
  requiresReview: boolean;
};

type BackendHistory = Array<{ action: string; actor: string; reason: string; createdAt: string }>;

type BackendCase = Omit<ModerationCase, "status" | "history"> & {
  status: "open" | "assigned" | "resolved" | "closed";
  history: BackendHistory;
};

type BackendMedia = Pick<
  MediaReviewItem,
  "id" | "userId" | "userName" | "mediaType" | "status" | "thumbnail" | "submittedAt"
> & { url: string; note?: string };

type BackendTrustScore = Pick<TrustScoreRecord, "userId" | "userName" | "score" | "riskLevel"> & {
  restrictions: BackendRestrictions;
  factors: Record<string, number>;
};

type BackendReport = Omit<Partial<AdminReport>, "timeline"> & {
  timeline?: BackendHistory;
  id: string;
  reporterUserId: string;
  reportedUserId: string;
  category: string;
  severity: AdminReport["severity"];
  status: AdminReport["status"];
  createdAt: string;
};

type BackendSession = Partial<LiveSession> & {
  sessionId?: string;
  _id?: string;
  status: LiveSession["status"];
  createdAt: string;
};

export const API_URL = process.env.NEXT_PUBLIC_API_URL || "https://backend-teal-one-10.vercel.app";
export const USE_MOCKS = process.env.NEXT_PUBLIC_USE_MOCKS === "true";

function getStoredToken() {
  if (typeof window === "undefined") return "";
  return window.localStorage.getItem("delta_admin_token") || "";
}

function getStoredRefreshToken() {
  if (typeof window === "undefined") return "";
  return window.localStorage.getItem("delta_admin_refresh_token") || "";
}

function saveTokenPair(tokens: RefreshResponse) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem("delta_admin_token", tokens.accessToken);
  window.localStorage.setItem("delta_admin_refresh_token", tokens.refreshToken);
}

class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit, retry = true): Promise<T> {
  const token = getStoredToken();
  const response = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init?.headers,
    },
  });

  if (!response.ok) {
    const message = await responseMessage(response);
    if (retry && response.status === 401 && path !== "/auth/signin" && path !== "/auth/refresh") {
      const refreshed = await refreshSession();
      if (refreshed) return request<T>(path, init, false);
    }
    throw new ApiError(message, response.status);
  }

  const payload = (await response.json()) as ApiEnvelope<T>;
  return payload.data;
}

async function responseMessage(response: Response) {
  let message = `Request failed: ${response.status}`;
  try {
    const errorPayload = (await response.json()) as Partial<ApiEnvelope<unknown>>;
    message = errorPayload.message || errorPayload.error || message;
  } catch {
    // Keep the status-based message when the backend does not return JSON.
  }
  return message;
}

async function refreshSession() {
  const refreshToken = getStoredRefreshToken();
  if (!refreshToken) return false;

  const response = await fetch(`${API_URL}/auth/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refreshToken }),
  });

  if (!response.ok) return false;
  const payload = (await response.json()) as ApiEnvelope<RefreshResponse>;
  saveTokenPair(payload.data);
  return true;
}

async function named<T>(label: string, fetcher: () => Promise<T>) {
  try {
    return await fetcher();
  } catch (error) {
    const message = error instanceof Error ? error.message : "Request failed";
    throw new Error(`${label}: ${message}`);
  }
}

/** A list, or nothing when this role may not see it. */
async function list<T>(path: string): Promise<T[]> {
  try {
    return await request<T[]>(`/admin/${path}`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) return [];
    throw error;
  }
}

async function withFallback<T>(fetcher: () => Promise<T>, fallback: T) {
  if (USE_MOCKS) {
    try {
      return await fetcher();
    } catch {
      return fallback;
    }
  }

  return fetcher();
}

function mergeAnalytics(value: Partial<Analytics>): Analytics {
  const base = USE_MOCKS ? mockAnalytics : emptyAnalytics;
  return {
    ...base,
    ...value,
    growth: { ...base.growth, ...value.growth },
    datingFunnel: { ...base.datingFunnel, ...value.datingFunnel },
    liveMatchFunnel: { ...base.liveMatchFunnel, ...value.liveMatchFunnel },
    revenue: { ...base.revenue, ...value.revenue },
    safety: { ...base.safety, ...value.safety },
    operational: { ...base.operational, ...value.operational },
    topInterests: value.topInterests || base.topInterests,
  };
}

function normalizeRestrictions(value?: BackendRestrictions): AdminUser["restrictions"] {
  return {
    shadowRestricted: false,
    canLiveMatch: value?.canLiveMatch ?? true,
    canMessage: value?.canMessage ?? true,
    canLike: value?.canLike ?? true,
    requiresVerification: value?.requiresReview ?? false,
  };
}

function normalizeHistory(history: BackendHistory = []): HistoryEntry[] {
  return history.map(({ action, ...entry }) => ({ label: humanizeKey(action), ...entry }));
}

/** "highSeverityReports" and "suspend_user" as words */
function humanizeKey(key: string) {
  const words = key.replace(/_/g, " ").replace(/([A-Z])/g, " $1").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function normalizeCase(item: BackendCase): ModerationCase {
  const status = { open: "new", assigned: "assigned", resolved: "resolved", closed: "resolved" } as const;
  return {
    ...item,
    status: status[item.status],
    history: normalizeHistory(item.history),
    slaDueAt: "",
    template: "",
    appealStatus: "none",
    notes: [],
  };
}

function normalizeMedia(item: BackendMedia): MediaReviewItem {
  return {
    ...item,
    // encodeURI leaves quotes and brackets alone, and either would end the url
    thumbnail: `center / cover no-repeat url("${encodeURI(item.thumbnail).replace(/["()]/g, encodeURIComponent)}")`,
    source: "Member upload",
    notes: item.note ? [{ id: item.id, author: "Reviewer", body: item.note, createdAt: "" }] : [],
    relatedMediaIds: [],
    guideline: item.mediaType.startsWith("verification")
      ? "Shows the member's face clearly and matches their profile photos."
      : "Shows the member, without nudity, violence, contact details or children on their own.",
  };
}

function normalizeTrustScore(item: BackendTrustScore): TrustScoreRecord {
  return {
    ...item,
    restrictions: normalizeRestrictions(item.restrictions),
    factors: Object.entries(item.factors ?? {}).map(([key, value]) => ({
      label: humanizeKey(key),
      impact: 0,
      detail: String(value),
    })),
    history: [],
    triggers: [],
  };
}

function normalizeWallet(wallet: WalletSummary): WalletSummary {
  const count = (status: string) => wallet.transactions.filter((entry) => entry.status === status).length;
  return {
    ...wallet,
    failedSettlements: count("failed"),
    disputedCharges: count("disputed"),
    transactions: wallet.transactions.map((entry) => ({ ...entry, userId: wallet.userId, feature: "" })),
  };
}

function normalizeUser(user: BackendUser): AdminUser {
  return {
    id: user.id,
    email: user.email,
    phone: user.phone || "",
    name: user.name || user.email.split("@")[0] || "",
    age: user.age || 0,
    location: user.location || "",
    region: user.region || "",
    status: !user.status || user.status === "verified" ? "active" : user.status,
    emailVerified: user.emailVerified ?? false,
    phoneVerified: user.phoneVerified ?? false,
    verificationStatus: user.verificationStatus || "none",
    trustScore: user.trustScore || 0,
    riskLevel: user.riskLevel || "new",
    createdAt: user.createdAt || "",
    updatedAt: user.updatedAt || user.createdAt || "",
    lastLoginAt: user.lastLoginAt || "",
    subscription: user.subscription || "free",
    profile: {
      bio: "",
      intent: "",
      interests: [],
      media: [],
      prompts: [],
      ...user.profile,
    },
    restrictions: {
      ...normalizeRestrictions(user.restrictions),
    },
    wallet: {
      balance: 0,
      paidBalance: 0,
      bonusBalance: 0,
      reservedBalance: 0,
      lifetimePurchased: 0,
      lifetimeSpent: 0,
      ...user.wallet,
    },
    reportsFiled: user.reportsFiled || [],
    reportsAgainst: user.reportsAgainst || [],
    matches: user.matches || [],
    liveSessions: user.liveSessions || [],
    blocks: user.blocks || [],
    devices: user.devices || [],
    notes: user.notes || [],
  };
}

function normalizeReport(report: BackendReport): AdminReport {
  return {
    id: report.id,
    reporterUserId: report.reporterUserId,
    reportedUserId: report.reportedUserId,
    reporterName: report.reporterName || "",
    reportedName: report.reportedName || "",
    category: report.category,
    severity: report.severity,
    status: report.status,
    priority: report.priority || { low: 25, medium: 50, high: 75, critical: 100 }[report.severity],
    assignedTo: report.assignedTo || "",
    description: report.description || "",
    evidenceMediaIds: report.evidenceMediaIds || [],
    context: { messages: [], ...report.context },
    timeline: normalizeHistory(report.timeline),
    notes: report.notes || [],
    slaDueAt: report.slaDueAt || "",
    createdAt: report.createdAt,
    updatedAt: report.updatedAt || report.createdAt,
  };
}

function normalizeSession(session: BackendSession): LiveSession {
  return {
    sessionId: session.sessionId || session._id || "",
    roomName: session.roomName || "",
    participants: session.participants || [],
    participantNames: session.participantNames || [],
    status: session.status,
    billingStatus: session.billingStatus || "reserved",
    region: session.region || "",
    intent: session.intent || "",
    interest: session.interest || "",
    durationSeconds: session.durationSeconds || 0,
    chargeDelt: session.chargeDelt || 0,
    reported: session.reported || false,
    disconnectReason: session.disconnectReason || "",
    connectionQuality: session.connectionQuality || [],
    reports: session.reports || [],
    events: session.events || [],
    notes: session.notes || [],
    startedAt: session.startedAt,
    endedAt: session.endedAt,
    createdAt: session.createdAt,
  };
}

export const adminApi = {
  signIn: (body: { email: string; password: string }) =>
    request<SignInResponse>("/auth/signin", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  analytics: () =>
    withFallback(async () => mergeAnalytics(await request<Partial<Analytics>>("/admin/analytics")), mockAnalytics),
  users: (status = "") => {
    const query = new URLSearchParams({ limit: "100" });
    if (status) query.set("status", status);
    return withFallback(
      async () => (await request<BackendUser[]>(`/admin/users?${query}`)).map(normalizeUser),
      mockUsers,
    );
  },
  reports: (status = "") => {
    const query = new URLSearchParams({ limit: "100" });
    if (status) query.set("status", status);
    return withFallback(
      async () => (await list<BackendReport>(`reports?${query}`)).map(normalizeReport),
      mockReports,
    );
  },
  sessions: (status = "") => {
    const query = new URLSearchParams({ limit: "100" });
    if (status) query.set("status", status);
    return withFallback(
      async () => (await request<BackendSession[]>(`/admin/sessions?${query}`)).map(normalizeSession),
      mockSessions,
    );
  },
  dashboard: async (): Promise<AdminDataset> => {
    const [analytics, users, reports, sessions] = await Promise.all([
      named("Analytics", adminApi.analytics),
      named("Users", () => adminApi.users()),
      named("Reports", () => adminApi.reports()),
      named("Live sessions", () => adminApi.sessions()),
    ]);
    if (USE_MOCKS) return { ...mockDashboardData, analytics, users, reports, sessions };

    const [cases, media, trustScores, wallets, auditLogs, adminAccounts] = await Promise.all([
      named("Cases", () => list<BackendCase>("cases?limit=100")),
      named("Media", () => list<BackendMedia>("media?limit=100")),
      named("Trust scores", () => list<BackendTrustScore>("trust-scores?limit=100")),
      named("Wallets", () => list<WalletSummary>("wallets?limit=50")),
      named("Audit logs", () => list<AuditLog>("audit-logs?limit=100")),
      named("Admins", () => list<AdminAccount>("admins")),
    ]);

    return {
      ...emptyDataset,
      analytics,
      users,
      reports,
      sessions,
      cases: cases.map(normalizeCase),
      media: media.map(normalizeMedia),
      trustScores: trustScores.map(normalizeTrustScore),
      wallets: wallets.map(normalizeWallet),
      auditLogs,
      adminAccounts,
    };
  },
  updateUser: (id: string, body: { status?: AdminUser["status"]; verificationStatus?: string; reason: string }) =>
    request<AdminUser>(`/admin/users/${id}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  createAdmin: (body: { email: string; password: string; name?: string; role: AdminRole; reason: string }) =>
    request<AdminAccount>("/admin/admins", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  actOnReport: (id: string, body: { action: string; reason: string }) =>
    request<unknown>(`/admin/reports/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  reviewMedia: (id: string, body: { status: MediaReviewItem["status"]; notes?: string }) =>
    request<unknown>(`/media/${id}/status`, { method: "PATCH", body: JSON.stringify(body) }),
  adjustWallet: (userId: string, body: { amount: number; reason: string }) =>
    request<unknown>("/wallet/admin/adjust", {
      method: "POST",
      body: JSON.stringify({ userId, ...body, idempotencyKey: `admin-${userId}-${Date.now()}` }),
    }),
  updateAdmin: (id: string, body: { role?: AdminRole; status?: "suspended"; reason: string }) =>
    request<unknown>(`/admin/admins/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
};
