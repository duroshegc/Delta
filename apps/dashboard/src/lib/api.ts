import type {
  AdminAccount,
  AdminDataset,
  AdminReport,
  AdminRole,
  AdminUser,
  Analytics,
  Appeal,
  BlogPost,
  AuditLog,
  HistoryEntry,
  LiveSession,
  MediaReviewItem,
  ModerationCase,
  SystemSettings,
  CallCheck,
  ScamRisk,
  TrustScoreRecord,
  WalletSummary,
} from "@/types/admin";
import { mockAnalytics, mockDashboardData, mockReports, mockSessions, mockUsers } from "./mock-data";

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
  "id" | "userId" | "userName" | "mediaType" | "status" | "thumbnail" | "submittedAt" | "otherPhotos" | "steps" | "sameOn" | "verifiedMember"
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

export const API_URL = process.env.NEXT_PUBLIC_API_URL || "https://delta-api.crosswirex.app";
/** The public website */
export const SITE_URL = "https://delta.crosswirex.app";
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
  window.localStorage.setItem("delta_admin_token", tokens.accessToken);
  window.localStorage.setItem("delta_admin_refresh_token", tokens.refreshToken);
}

class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** Forgets who was signed in and goes to the sign-in page. */
function leave() {
  for (const key of ["token", "refresh_token", "role", "session_expires_at"]) {
    window.localStorage.removeItem(`delta_admin_${key}`);
  }
  document.cookie = "delta_admin_session=; path=/; max-age=0; SameSite=Lax";
  document.cookie = "delta_admin_role=; path=/; max-age=0; SameSite=Lax";
  window.location.href = "/login";
}

/** Ends the session on the API too, so the tokens stop working. */
export async function signOut() {
  try {
    if (!USE_MOCKS) {
      await fetch(`${API_URL}/auth/signout`, {
        method: "POST",
        headers: { Authorization: `Bearer ${getStoredToken()}` },
        signal: AbortSignal.timeout(3000),
      });
    }
  } catch {
    // Signing out here must work without the API as well.
  }
  leave();
}

async function request<T>(path: string, init?: RequestInit, retry = true): Promise<T> {
  const token = getStoredToken();
  const response = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      // A browser names the type of a file upload itself
      ...(init?.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init?.headers,
    },
  });

  if (!response.ok) {
    const message = await responseMessage(response);
    if (retry && response.status === 401 && path !== "/auth/signin" && path !== "/auth/refresh") {
      // Another request, or another tab, may have renewed it in the meantime.
      if (getStoredToken() !== token || (await refreshSession())) return request<T>(path, init, false);
      leave();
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

let refreshing: Promise<boolean> | null = null;

/** The dashboard asks for many things at once, and they must share one renewal. */
function refreshSession() {
  refreshing ??= renewTokens().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

/** False when the person has to sign in again. */
async function renewTokens() {
  const refreshToken = getStoredRefreshToken();
  if (!refreshToken) return false;

  const response = await fetch(`${API_URL}/auth/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refreshToken }),
  });

  // Trouble on the API's side is no reason to sign anyone out.
  if (response.status >= 500 || response.status === 429) {
    throw new ApiError(await responseMessage(response), response.status);
  }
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
    guideline: item.mediaType.startsWith("verification")
      ? "Is this a real person, filmed live, doing every step below in this order? Is it the same person as in the photos? Reject a video of a screen or printed photo, or a face that flickers when a hand crosses it. Approving gives the verified badge. The video is deleted either way."
      : item.mediaType.startsWith("chat_")
      ? "Sent in a private chat that was reported. Reject it if it breaks the community guidelines: the other person can then no longer open it."
      : item.verifiedMember && item.mediaType === "profile_image"
        ? "This member is verified. Reject it unless it shows the same person as the checked photos below, without nudity, violence or contact details."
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
    samePhone: report.samePhone || [],
    reportedName: report.reportedName || "",
    category: report.category,
    severity: report.severity,
    status: report.status,
    priority: report.priority || { low: 25, medium: 50, high: 75, critical: 100 }[report.severity],
    assignedTo: report.assignedTo || "",
    description: report.description || "",
    evidenceMediaIds: report.evidenceMediaIds || [],
    context: { messages: [], ...report.context },
    ncmec: report.ncmec,
    signIns: report.signIns,
    kept: report.kept,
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
    withFallback(() => request<Analytics>("/admin/analytics"), mockAnalytics),
  users: ({ q = "", status = "" } = {}) => {
    const query = new URLSearchParams({ limit: "100" });
    if (q) query.set("q", q);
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

    const [cases, media, trustScores, scamRisks, callChecks, wallets, auditLogs, adminAccounts, appeals, settings] = await Promise.all([
      named("Cases", () => list<BackendCase>("cases?limit=100")),
      named("Media", () => list<BackendMedia>("media?limit=100")),
      named("Trust scores", () => list<BackendTrustScore>("trust-scores?limit=100")),
      named("Possible scams", () => list<ScamRisk>("scam-risks?limit=100")),
      named("Camera checks", () => list<CallCheck>("call-checks?limit=100")),
      named("Wallets", () => list<WalletSummary>("wallets?limit=50")),
      named("Audit logs", () => list<AuditLog>("audit-logs?limit=100")),
      named("Admins", () => list<AdminAccount>("admins")),
      named("Appeals", () => list<Appeal>("appeals?limit=100")),
      named("Settings", () => request<SystemSettings>("/admin/settings")),
    ]);

    return {
      analytics,
      users,
      reports,
      sessions,
      cases: cases.map(normalizeCase),
      media: media.map(normalizeMedia),
      trustScores: trustScores.map(normalizeTrustScore),
      scamRisks,
      callChecks,
      wallets: wallets.map(normalizeWallet),
      auditLogs,
      adminAccounts,
      appeals,
      settings,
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
  addNote: (id: string, body: string) =>
    request<unknown>(`/admin/users/${id}/notes`, { method: "POST", body: JSON.stringify({ body }) }),
  warnUser: (id: string, body: string) =>
    request<unknown>(`/admin/users/${id}/warnings`, { method: "POST", body: JSON.stringify({ body }) }),
  decideAppeal: (id: string, body: { decision: "approved" | "rejected"; answer: string }) =>
    request<unknown>(`/admin/appeals/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  actOnReport: (id: string, body: { action: string; reason: string; number?: string }) =>
    request<unknown>(`/admin/reports/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  decideScam: (userId: string, body: { isScam: boolean; reason: string }) =>
    request<unknown>(`/admin/scam-risks/${userId}`, { method: "POST", body: JSON.stringify(body) }),
  decideCallCheck: (id: string, body: { nudity: boolean; reason: string }) =>
    request<unknown>(`/admin/call-checks/${id}`, { method: "POST", body: JSON.stringify(body) }),
  reviewMedia: (id: string, body: { status: MediaReviewItem["status"]; notes?: string }) =>
    request<unknown>(`/media/${id}/status`, { method: "PATCH", body: JSON.stringify(body) }),
  adjustWallet: (userId: string, body: { amount: number; reason: string }) =>
    request<unknown>("/wallet/admin/adjust", {
      method: "POST",
      body: JSON.stringify({ userId, ...body, idempotencyKey: `admin-${userId}-${Date.now()}` }),
    }),
  posts: () => withFallback(() => request<BlogPost[]>("/admin/posts"), []),
  savePost: (body: Pick<BlogPost, "title" | "slug" | "description" | "body" | "status">, id?: string) =>
    request<BlogPost>(`/admin/posts${id ? `/${id}` : ""}`, { method: id ? "PUT" : "POST", body: JSON.stringify(body) }),
  uploadPostImage: (file: File) => {
    const body = new FormData();
    body.append("file", file);
    return request<{ url: string }>("/admin/posts/images", { method: "POST", body });
  },
  deletePost: (id: string) => request<unknown>(`/admin/posts/${id}`, { method: "DELETE" }),
  updateAdmin: (id: string, body: { role?: AdminRole; status?: "active" | "suspended"; reason: string }) =>
    request<unknown>(`/admin/admins/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
};
