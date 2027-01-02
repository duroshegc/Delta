"use client";

import {
  Activity,
  AlertTriangle,
  Ban,
  BarChart3,
  Bell,
  Calendar,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleDollarSign,
  Clock3,
  Coins,
  Compass,
  Database,
  FileText,
  Flag,
  Gauge,
  Heart,
  Image,
  LayoutDashboard,
  ListChecks,
  LogOut,
  MapPin,
  MonitorCog,
  Newspaper,
  Radio,
  RefreshCw,
  Scale,
  Search,
  Settings,
  Shield,
  ShieldAlert,
  ShieldCheck,
  UserCog,
  Users,
  Video,
  Wallet,
  XCircle,
} from "lucide-react";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import type { ElementType, ReactElement, ReactNode } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { USE_MOCKS, adminApi, signOut } from "@/lib/api";
import { useAsk } from "./ask-dialog";
import type { AskField } from "./ask-dialog";
import { BlogView } from "./blog-view";
import type {
  AdminAccount,
  AdminDataset,
  Ranking,
  AdminReport,
  AdminRole,
  AdminUser,
  Appeal,
  AuditLog,
  HistoryEntry,
  LiveSession,
  MediaReviewItem,
  ModerationCase,
  SystemSettings,
  Tone,
  PhotoOwner,
  CallCheck,
  ScamRisk,
  TrustScoreRecord,
  WalletSummary,
} from "@/types/admin";

type ViewKey =
  | "overview"
  | "users"
  | "reports"
  | "cases"
  | "appeals"
  | "sessions"
  | "media"
  | "trust"
  | "wallet"
  | "analytics"
  | "audit"
  | "admins"
  | "blog"
  | "settings";

type OnMessage = (userId: string, name: string, kind: "note" | "warning") => void;

type NavItem = {
  key: ViewKey;
  label: string;
  icon: ElementType;
  roles: AdminRole[] | "all";
};

const roleLabels: Record<AdminRole, string> = {
  super_admin: "Super admin",
  admin: "Admin",
  trust_safety_manager: "Trust & Safety Manager",
  moderator: "Moderator",
  support: "Support",
  finance: "Finance",
  analyst: "Analyst",
};

const navItems: NavItem[] = [
  { key: "overview", label: "Overview", icon: LayoutDashboard, roles: "all" },
  { key: "users", label: "Users", icon: Users, roles: "all" },
  { key: "reports", label: "Reports", icon: Flag, roles: ["super_admin", "admin", "trust_safety_manager", "moderator", "support"] },
  { key: "cases", label: "Cases", icon: ListChecks, roles: ["super_admin", "admin", "trust_safety_manager", "moderator"] },
  { key: "appeals", label: "Appeals", icon: Scale, roles: ["super_admin", "admin", "trust_safety_manager", "moderator"] },
  { key: "sessions", label: "Live sessions", icon: Video, roles: ["super_admin", "admin", "trust_safety_manager", "moderator", "support", "analyst"] },
  { key: "media", label: "Media review", icon: Image, roles: ["super_admin", "admin", "trust_safety_manager", "moderator"] },
  { key: "trust", label: "Trust & safety", icon: ShieldCheck, roles: ["super_admin", "admin", "trust_safety_manager", "moderator"] },
  { key: "wallet", label: "Wallet", icon: Wallet, roles: ["super_admin", "admin", "support", "finance"] },
  { key: "analytics", label: "Analytics", icon: BarChart3, roles: ["super_admin", "admin", "trust_safety_manager", "finance", "analyst"] },
  { key: "audit", label: "Audit logs", icon: FileText, roles: ["super_admin", "admin", "trust_safety_manager"] },
  { key: "admins", label: "Admins", icon: UserCog, roles: ["super_admin", "admin"] },
  { key: "blog", label: "Blog", icon: Newspaper, roles: ["super_admin", "admin"] },
  { key: "settings", label: "Settings", icon: Settings, roles: ["super_admin", "admin", "trust_safety_manager"] },
];

const reasonField: AskField = { name: "reason", label: "Reason", type: "textarea", min: 3, hint: "Kept in the audit log." };
const roleField: AskField = { name: "role", label: "Role", type: "select", options: Object.entries(roleLabels) };

const noUserFilters = { query: "", status: "all", verification: "all", region: "all", minTrust: "0", sort: "createdAt" };
const pageSize = 10;
const sessionDurationMs = 1000 * 60 * 60 * 8;
const sessionWarningMs = 1000 * 60 * 15;

export function AdminDashboard() {
  const [activeView, setActiveView] = useState("overview");
  const [dialog, ask] = useAsk();
  const [data, setData] = useState<AdminDataset | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [role, setRole] = useState<AdminRole>("super_admin");
  const [toast, setToast] = useState("");
  const [sessionExpiresAt, setSessionExpiresAt] = useState(0);
  const [selectedReportIds, setSelectedReportIds] = useState<string[]>([]);
  const [selectedMediaIds, setSelectedMediaIds] = useState<string[]>([]);
  const [userFilters, setUserFilters] = useState(noUserFilters);
  const [foundUsers, setFoundUsers] = useState<AdminUser[] | null>(null);
  const [reportFilters, setReportFilters] = useState({ status: "all", severity: "all", category: "all", sort: "priority" });
  const [caseStatus, setCaseStatus] = useState("all");
  const [sessionFilters, setSessionFilters] = useState({ query: "", status: "all", region: "all", interest: "all", reportedOnly: false });
  const [mediaFilters, setMediaFilters] = useState({ status: "all", type: "all" });
  const [walletQuery, setWalletQuery] = useState("");
  const [auditQuery, setAuditQuery] = useState("");
  const [auditAction, setAuditAction] = useState("all");
  const [transactionFilter, setTransactionFilter] = useState("all");
  const [userPage, setUserPage] = useState(1);
  const [selectedUserId, setSelectedUserId] = useState("");
  const [selectedReportId, setSelectedReportId] = useState("");
  const [selectedSessionId, setSelectedSessionId] = useState("");
  const [selectedMediaId, setSelectedMediaId] = useState("");
  const [selectedWalletId, setSelectedWalletId] = useState("");
  const [selectedTrustId, setSelectedTrustId] = useState("");

  useEffect(() => {
    const storedRole = window.localStorage.getItem("delta_admin_role") as AdminRole | null;
    if (storedRole && roleLabels[storedRole]) setRole(storedRole);
    setSessionExpiresAt(readSessionExpiry());
  }, []);

  const latestLoad = useRef(0);
  const loadDashboard = useCallback(async () => {
    const thisLoad = ++latestLoad.current;
    setLoading(true);
    try {
      const nextData = await adminApi.dashboard();
      // A slow, older answer must not undo what a newer one shows.
      if (thisLoad !== latestLoad.current) return;
      setData(nextData);
      setSelectedUserId((current) => current || nextData.users[0]?.id || "");
      setSelectedReportId((current) => current || nextData.reports[0]?.id || "");
      setSelectedSessionId((current) => current || nextData.sessions[0]?.sessionId || "");
      setSelectedMediaId((current) => current || nextData.media[0]?.id || "");
      setSelectedWalletId((current) => current || nextData.wallets[0]?.userId || "");
      setSelectedTrustId((current) => current || nextData.trustScores[0]?.userId || "");
      setLastUpdated(new Date());
      setLoadError("");
    } catch (error) {
      if (thisLoad !== latestLoad.current) return;
      setLoadError(error instanceof Error ? error.message : "Unable to load dashboard data");
    } finally {
      if (thisLoad === latestLoad.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDashboard();
    const interval = window.setInterval(() => {
      if (!document.hidden) loadDashboard();
    }, 60000);
    return () => window.clearInterval(interval);
  }, [loadDashboard]);

  // The section is in the address, so reloading and going back keep it.
  useEffect(() => {
    const showSection = () => setActiveView(window.location.hash.slice(1) || "overview");
    showSection();
    window.addEventListener("hashchange", showSection);
    return () => window.removeEventListener("hashchange", showSection);
  }, []);

  // The dashboard holds the newest members only. The API searches all of them.
  const userQuery = userFilters.query.trim();
  const closedStatus = ["suspended", "banned", "deleted"].includes(userFilters.status) ? userFilters.status : "";
  useEffect(() => {
    if (!userQuery && !closedStatus) {
      setFoundUsers(null);
      return;
    }
    let current = true;
    const timeout = window.setTimeout(async () => {
      try {
        const users = await adminApi.users({ q: userQuery, status: closedStatus });
        if (current) setFoundUsers(users);
      } catch (error) {
        if (current) setToast(error instanceof Error ? error.message : "The search did not work. Try again");
      }
    }, 300);
    return () => {
      current = false;
      window.clearTimeout(timeout);
    };
  }, [userQuery, closedStatus, lastUpdated]);

  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(() => setToast(""), 5000);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  useEffect(() => {
    window.localStorage.setItem("delta_admin_role", role);
    document.cookie = `delta_admin_role=${role}; path=/; max-age=${sessionDurationMs / 1000}; SameSite=Lax`;
  }, [role]);

  useEffect(() => {
    function checkSession() {
      const expiresAt = readSessionExpiry();
      setSessionExpiresAt(expiresAt);
      if (expiresAt && Date.now() > expiresAt) {
        signOut();
      }
    }

    checkSession();
    const interval = window.setInterval(checkSession, 30000);
    return () => window.clearInterval(interval);
  }, []);

  const visibleNav = navItems.filter((item) => canAccess(item.roles, role));

  /** Does something through the API, then shows what is true afterwards. */
  async function act(done: string, call: () => Promise<unknown>) {
    if (USE_MOCKS) {
      setToast("This is sample data, so nothing was changed");
      return;
    }
    try {
      await call();
      setToast(done);
    } catch (error) {
      setToast(error instanceof Error ? error.message : "That did not work. Try again");
    }
    await loadDashboard();
  }

  async function askReason(title: string, confirm: string, options: { text?: string; danger?: boolean } = {}) {
    const answers = await ask({ title, confirm, ...options, fields: [{ ...reasonField }] });
    return answers?.reason ?? null;
  }

  async function handleUserAction(userId: string, name: string, action: string) {
    const choice = ({
      suspend: ["suspended", "Suspend", "They cannot use the app until someone lifts this."],
      ban: ["banned", "Ban", "This closes the account. They can appeal."],
      lift_suspension: ["active", "Reopen", "They can use the app again."],
    } as const)[action];
    if (!choice) return;
    const [status, verb, text] = choice;
    const reason = await askReason(`${verb} ${name}`, verb, { text, danger: status !== "active" });
    if (!reason) return;
    await act(`${name} is now ${status}`, () => adminApi.updateUser(userId, { status, reason }));
  }

  async function handleMessage(userId: string, name: string, kind: "note" | "warning") {
    const isNote = kind === "note";
    const answers = await ask({
      title: isNote ? `Note about ${name}` : `Warn ${name}`,
      text: isNote ? "Only staff can see this." : "The member gets this text by email.",
      confirm: isNote ? "Save note" : "Send warning",
      fields: [{ name: "body", label: isNote ? "Note" : "Warning", type: "textarea", min: 3, max: 2000 }],
    });
    if (!answers) return;
    await act(isNote ? "Note saved" : "Warning sent", () =>
      isNote ? adminApi.addNote(userId, answers.body) : adminApi.warnUser(userId, answers.body),
    );
  }

  async function handleAppeal(id: string, decision: "approved" | "rejected") {
    const name = data?.appeals.find((item) => item.id === id)?.userName ?? "this member";
    const opens = decision === "approved";
    const answers = await ask({
      title: opens ? `Open the account of ${name}` : `Keep the account of ${name} closed`,
      text: opens
        ? "This opens the account again and dismisses the reports from before the appeal, except open ones about someone underage."
        : "The account stays closed.",
      confirm: opens ? "Open account" : "Keep closed",
      danger: !opens,
      fields: [{ name: "answer", label: "Your answer, sent by email", type: "textarea", min: 3, max: 2000 }],
    });
    if (!answers) return;
    await act(`Appeal ${decision}`, () => adminApi.decideAppeal(id, { decision, answer: answers.answer }));
  }

  async function handleReportAction(reportId: string, action: string) {
    if (action === "sent_to_ncmec") {
      const answers = await ask({
        title: "Reported to NCMEC",
        text: "First report it at report.cybertip.org, and suspend the member here. Then enter the number NCMEC gave you. Everything about this report then stays for a year, as the law asks.",
        confirm: "Save",
        fields: [
          { name: "number", label: "CyberTipline report number", min: 4, max: 20, hint: "Digits only" },
          { name: "reason", label: "What was found", type: "textarea", min: 3, max: 500 },
        ],
      });
      if (!answers) return;
      await act("Reported to NCMEC: saved", () =>
        adminApi.actOnReport(reportId, { action, reason: answers.reason, number: answers.number }));
      return;
    }
    const suspends = action === "suspend_user";
    const verb = suspends ? "Suspend" : capitalize(humanize(action));
    const reason = await askReason(suspends ? "Suspend the reported member" : `${verb} this report`, verb, { danger: suspends });
    if (!reason) return;
    await act(`${verb}: saved`, () => adminApi.actOnReport(reportId, { action, reason }));
  }

  async function handleBulkReports(action: "assign" | "dismiss") {
    if (!selectedReportIds.length) return;
    const count = selectedReportIds.length;
    const reason = await askReason(`${capitalize(action)} ${count} ${count === 1 ? "report" : "reports"}`, capitalize(action));
    if (!reason) return;
    await act(`${count} ${count === 1 ? "report" : "reports"} updated`, async () => {
      for (const id of selectedReportIds) await adminApi.actOnReport(id, { action, reason });
    });
    setSelectedReportIds([]);
  }

  async function handleScam(userId: string, isScam: boolean) {
    const name = data?.scamRisks.find((item) => item.userId === userId)?.userName ?? "this member";
    const reason = isScam
      ? await askReason(`Suspend ${name} as a scammer`, "Suspend", { danger: true })
      : await askReason(`${name} is not a scammer`, "Take off the list");
    if (!reason) return;
    await act(isScam ? `${name} is now suspended` : `${name} is off the list`, () =>
      adminApi.decideScam(userId, { isScam, reason }),
    );
  }

  async function handleCallCheck(check: CallCheck, nudity: boolean) {
    const reason = nudity
      ? await askReason(`Open a report about ${check.userName}`, "Open report", { danger: true })
      : await askReason("This shows no nudity", "Delete the picture");
    if (!reason) return;
    await act(nudity ? "Saved as a report. Decide there what happens next" : "The picture is deleted", () =>
      adminApi.decideCallCheck(check.id, { nudity, reason }),
    );
  }

  async function handleMediaAction(ids: string[], status: MediaReviewItem["status"]) {
    if (!ids.length) return;
    const verb = status === "rejected" ? "Reject" : "Escalate";
    const notes = status === "approved"
      ? undefined
      : await askReason(ids.length === 1 ? `${verb} this item` : `${verb} ${ids.length} items`, verb, { danger: status === "rejected" });
    if (notes === null) return;
    await act(ids.length === 1 ? `Media ${humanize(status)}` : `${ids.length} items ${humanize(status)}`, async () => {
      for (const id of ids) await adminApi.reviewMedia(id, { status, notes });
    });
    setSelectedMediaIds([]);
    // On to the next one that waits
    setSelectedMediaId((data?.media.find((item) => item.status === "pending" && !ids.includes(item.id)) ?? { id: ids[0] }).id);
  }

  async function handleWalletAction(userId: string) {
    const wallet = data?.wallets.find((item) => item.userId === userId);
    const answers = await ask({
      title: `Adjust the wallet of ${wallet?.userName ?? "this member"}`,
      text: wallet && `The balance is ${formatNumber(wallet.balance)} delts.`,
      confirm: "Adjust",
      fields: [
        { name: "amount", label: "Delts to add", type: "number", value: "10", hint: "Use a minus to take some away." },
        { ...reasonField },
      ],
    });
    const amount = Number(answers?.amount);
    if (!answers || !amount) return;
    await act("Wallet adjusted", () => adminApi.adjustWallet(userId, { amount, reason: answers.reason }));
  }

  async function handleAdminAction(adminId: string, action: string) {
    const account = data?.adminAccounts.find((item) => item.id === adminId);
    if (!account) return;
    if (action === "assign_role") {
      const answers = await ask({
        title: `Role of ${account.name}`,
        confirm: "Change role",
        fields: [{ ...roleField, value: account.role }, { ...reasonField }],
      });
      if (!answers) return;
      await act(`${account.name} updated`, () =>
        adminApi.updateAdmin(adminId, { role: answers.role as AdminRole, reason: answers.reason }),
      );
      return;
    }
    const restores = action === "restore";
    const reason = restores
      ? await askReason(`Give ${account.name} access again`, "Restore")
      : await askReason(`Take away access from ${account.name}`, "Revoke", { danger: true });
    if (!reason) return;
    await act(`${account.name} updated`, () =>
      adminApi.updateAdmin(adminId, { status: restores ? "active" : "suspended", reason }),
    );
  }

  async function createAdminAccount() {
    const answers = await ask({
      title: "Create an admin",
      confirm: "Create admin",
      fields: [
        { name: "email", label: "Email", type: "email", max: 254 },
        { name: "name", label: "Name", max: 100 },
        { ...roleField, value: "moderator" },
        { name: "password", label: "Temporary password", min: 8, max: 128, hint: "At least 8 characters, with a capital, a small letter, a number and a symbol." },
        { ...reasonField, value: "Admin onboarding" },
      ],
    });
    if (!answers) return;
    const { email, name, password, reason } = answers;
    await act(`${email} can now sign in`, () => adminApi.createAdmin({ email, name, role: answers.role as AdminRole, password, reason }));
  }

  /** Shows one member, also when they are not among the newest ones. */
  function openMember(userId: string) {
    setUserFilters({ ...noUserFilters, query: userId });
    setSelectedUserId(userId);
    setUserPage(1);
    window.location.hash = "users";
  }

  function exportAuditLogs(logs: AuditLog[]) {
    const csv = ["createdAt,actor,target,action,resourceType,reason"]
      .concat(logs.map((log) => [log.createdAt, log.actor, log.target, log.action, log.resourceType, log.reason].map(csvCell).join(",")))
      .join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "delta-audit-logs.csv";
    link.click();
    URL.revokeObjectURL(url);
  }

  if (!data) {
    return (
      <main className="admin-shell loading-shell">
        <section className="loading-panel">
          <div className="brand-mark" aria-hidden="true"><span>Δ</span></div>
          <h1>Delta admin</h1>
          <p>{loadError || (loading ? "Syncing admin data" : "Preparing console")}</p>
          {loadError && (
            <button className="secondary-action" type="button" onClick={() => window.location.reload()}>
              Retry
            </button>
          )}
        </section>
      </main>
    );
  }

  const resolvedActiveView = visibleNav.some((item) => item.key === activeView) ? (activeView as ViewKey) : "overview";
  const waiting: Partial<Record<ViewKey, number>> = {
    reports: data.analytics.safety.openReports,
    appeals: data.analytics.rightNow.openAppeals,
    media: data.analytics.rightNow.photosWaiting + data.analytics.rightNow.selfiesWaiting,
    trust: data.analytics.rightNow.possibleScams + data.analytics.rightNow.callChecks,
  };

  const selectedReport = data.reports.find((report) => report.id === selectedReportId) || data.reports[0] || null;
  const selectedCase = (selectedReport ? data.cases.find((entry) => entry.reportId === selectedReport.id) : null) || data.cases[0] || null;
  const selectedSession = data.sessions.find((session) => session.sessionId === selectedSessionId) || data.sessions[0] || null;
  const selectedMedia = data.media.find((item) => item.id === selectedMediaId) || data.media[0] || null;
  const selectedWallet = data.wallets.find((wallet) => wallet.userId === selectedWalletId) || data.wallets[0] || null;
  const selectedTrustScore = data.trustScores.find((score) => score.userId === selectedTrustId) || data.trustScores[0] || null;

  const userRegions = unique(data.users.map((user) => user.region));
  const reportCategories = unique(data.reports.map((report) => report.category));
  const sessionRegions = unique(data.sessions.map((session) => session.region));
  const sessionInterests = unique(data.sessions.map((session) => session.interest));

  const filteredUsers = filterUsers(foundUsers ?? data.users, userFilters);
  const selectedUser = filteredUsers.find((user) => user.id === selectedUserId) || filteredUsers[0] || null;
  const totalUserPages = Math.max(1, Math.ceil(filteredUsers.length / pageSize));
  const pagedUsers = filteredUsers.slice((userPage - 1) * pageSize, userPage * pageSize);
  const filteredReports = filterReports(data.reports, reportFilters);
  const filteredCases = data.cases.filter((item) => caseStatus === "all" || item.status === caseStatus);
  const filteredSessions = filterSessions(data.sessions, sessionFilters);
  const filteredMedia = data.media.filter((item) => {
    const statusMatch = mediaFilters.status === "all" || item.status === mediaFilters.status;
    const typeMatch = mediaFilters.type === "all" || item.mediaType === mediaFilters.type;
    return statusMatch && typeMatch;
  });
  const filteredWallets = data.wallets.filter((wallet) => `${wallet.userName} ${wallet.userId}`.toLowerCase().includes(walletQuery.toLowerCase()));
  const filteredAudit = data.auditLogs.filter((log) => {
    const needle = `${log.actor} ${log.target} ${log.action} ${log.reason}`.toLowerCase();
    const queryMatch = !auditQuery || needle.includes(auditQuery.toLowerCase());
    const actionMatch = auditAction === "all" || log.action.includes(auditAction);
    return queryMatch && actionMatch;
  });
  const sessionRemainingMs = Math.max(0, sessionExpiresAt - Date.now());

  return (
    <main className="admin-shell">
      <aside className="sidebar">
        <div className="brand-row">
          <div className="brand-mark" aria-hidden="true"><span>Δ</span></div>
          <div>
            <strong>Delta</strong>
            <small>Admin console</small>
          </div>
        </div>

        <nav className="nav-list" aria-label="Dashboard sections">
          {visibleNav.map((item) => {
            const Icon = item.icon;
            return (
              <a
                key={item.key}
                href={`#${item.key}`}
                title={item.label}
                className={resolvedActiveView === item.key ? "nav-item active" : "nav-item"}
                aria-current={resolvedActiveView === item.key ? "page" : undefined}
              >
                <Icon size={18} />
                <span>{item.label}</span>
                {Boolean(waiting[item.key]) && <em className="nav-count" aria-label={`${waiting[item.key]} waiting`}>{waiting[item.key]! > 99 ? "99+" : waiting[item.key]}</em>}
              </a>
            );
          })}
        </nav>

        <div className="sidebar-card">
          <div className="live-dot" />
          <div>
            <strong>{formatNumber(data.analytics.rightNow.calls)} active {data.analytics.rightNow.calls === 1 ? "call" : "calls"}</strong>
          </div>
        </div>
      </aside>

      <section className="workspace">
        <header className="topbar">
          <div>
            <h1>{titleFor(resolvedActiveView)}</h1>
            <p className="topbar-status" role="status">
              {roleLabels[role]} · {loading ? "Updating…" : lastUpdated ? `Updated ${lastUpdated.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : ""}
              {sessionRemainingMs < sessionWarningMs && <span className="session-warning"> · Signed in for {formatSessionTime(sessionRemainingMs)}</span>}
            </p>
          </div>
          <div className="topbar-actions">
            <button className="icon-button" type="button" aria-label="Update now" title="Update now" disabled={loading} onClick={loadDashboard}>
              <RefreshCw size={18} className={loading ? "spinning" : undefined} />
            </button>
            <button className="icon-button" type="button" aria-label="Log out" title="Log out" onClick={signOut}>
              <LogOut size={18} />
            </button>
          </div>
        </header>

        {USE_MOCKS && <p className="notice">Sample data. Nothing you do here is saved.</p>}
        {loadError && <p className="notice danger" role="alert">These figures may be old: {loadError}</p>}
        {dialog}
        {toast && <div className="toast" role="status">{toast}</div>}

        {resolvedActiveView === "overview" && (
          <Overview data={data} />
        )}
        {resolvedActiveView === "users" && (
          <UsersView
            users={pagedUsers}
            allUsers={filteredUsers}
            selectedUser={selectedUser}
            filters={userFilters}
            regions={userRegions}
            page={userPage}
            totalPages={totalUserPages}
            role={role}
            onFilterChange={(key, value) => {
              setUserFilters((current) => ({ ...current, [key]: value }));
              setUserPage(1);
            }}
            onPageChange={setUserPage}
            onSelect={setSelectedUserId}
            onAction={handleUserAction}
            onMessage={handleMessage}
          />
        )}
        {resolvedActiveView === "reports" && (
          <ReportsView
            reports={filteredReports}
            selectedReport={selectedReport}
            selectedIds={selectedReportIds}
            filters={reportFilters}
            categories={reportCategories}
            role={role}
            onFilterChange={(key, value) => setReportFilters((current) => ({ ...current, [key]: value }))}
            onSelect={setSelectedReportId}
            onToggle={(id) => setSelectedReportIds((current) => toggleValue(current, id))}
            onBulk={handleBulkReports}
            onAction={handleReportAction}
            onMessage={handleMessage}
            onOpenMember={openMember}
          />
        )}
        {resolvedActiveView === "cases" && (
          <CasesView
            cases={filteredCases}
            selectedCase={selectedCase}
            status={caseStatus}
            role={role}
            onStatusChange={setCaseStatus}
            onSelect={setSelectedReportId}
            onAction={handleReportAction}
            onOpenMember={openMember}
          />
        )}
        {resolvedActiveView === "appeals" && (
          <AppealsView appeals={data.appeals} role={role} onDecide={handleAppeal} />
        )}
        {resolvedActiveView === "sessions" && (
          <SessionsView
            sessions={filteredSessions}
            selectedSession={selectedSession}
            filters={sessionFilters}
            regions={sessionRegions}
            interests={sessionInterests}
            onFilterChange={(key, value) => setSessionFilters((current) => ({ ...current, [key]: value } as typeof current))}
            onSelect={setSelectedSessionId}
          />
        )}
        {resolvedActiveView === "media" && (
          <MediaView
            media={filteredMedia}
            selectedMedia={selectedMedia}
            filters={mediaFilters}
            selectedIds={selectedMediaIds}
            role={role}
            onFilterChange={(key, value) => setMediaFilters((current) => ({ ...current, [key]: value }))}
            onSelect={setSelectedMediaId}
            onToggle={(id) => setSelectedMediaIds((current) => toggleValue(current, id))}
            onAction={handleMediaAction}
            onOpenMember={openMember}
          />
        )}
        {resolvedActiveView === "trust" && (
          <TrustView
            data={data}
            selectedScore={selectedTrustScore}
            onSelect={setSelectedTrustId}
            onUserAction={handleUserAction}
            onScam={handleScam}
            onCallCheck={handleCallCheck}
            onOpenMember={openMember}
          />
        )}
        {resolvedActiveView === "wallet" && (
          <WalletView
            analytics={data.analytics}
            wallets={filteredWallets}
            selectedWallet={selectedWallet}
            query={walletQuery}
            transactionFilter={transactionFilter}
            role={role}
            onQueryChange={setWalletQuery}
            onTransactionFilterChange={setTransactionFilter}
            onSelect={setSelectedWalletId}
            onAction={handleWalletAction}
            onOpenMember={openMember}
          />
        )}
        {resolvedActiveView === "analytics" && (
          <AnalyticsView data={data} />
        )}
        {resolvedActiveView === "audit" && (
          <AuditView
            logs={filteredAudit}
            query={auditQuery}
            action={auditAction}
            onQueryChange={setAuditQuery}
            onActionChange={setAuditAction}
            onExport={() => exportAuditLogs(filteredAudit)}
          />
        )}
        {resolvedActiveView === "admins" && (
          <AdminsView accounts={data.adminAccounts} role={role} onAction={handleAdminAction} onCreate={createAdminAccount} />
        )}
        {resolvedActiveView === "blog" && <BlogView ask={ask} onToast={setToast} />}
        {resolvedActiveView === "settings" && (
          <SettingsView settings={data.settings} />
        )}
      </section>
    </main>
  );
}

function Overview({ data }: { data: AdminDataset }) {
  const { analytics } = data;
  return (
    <div className="view-stack">
      <section className="metric-grid overview-grid">
        <Metric icon={Activity} label="DAU" value={formatNumber(analytics.growth.dau)} detail={`${formatNumber(analytics.growth.mau)} MAU`} tone="accent" />
        <Metric icon={Users} label="New signups" value={formatNumber(analytics.growth.signupsToday)} detail={`${formatNumber(analytics.growth.signupsWeek)} this week`} tone="success" />
        <Metric icon={Heart} label="Active matches" value={formatNumber(analytics.datingFunnel.matches)} detail={`${percent(analytics.datingFunnel.matchRate)} match rate`} tone="accent" />
        <Metric icon={Video} label="Live sessions" value={formatNumber(analytics.rightNow.calls)} detail={`${formatNumber(analytics.liveMatchFunnel.sessions)} total`} tone="live" />
        <Metric icon={Flag} label="Open reports" value={formatNumber(analytics.safety.openReports)} detail={`${formatNumber(analytics.safety.reports)} in total`} tone="danger" />
        <Metric icon={Coins} label="Sales today" value={currency(analytics.revenue.today)} detail={`${currency(analytics.revenue.week)} this week`} tone="delt" />
      </section>

      <section className="content-grid">
        <div className="panel chart-panel">
          <PanelHeader title="Operating trend" subtitle="New members, calls and reports a day" icon={BarChart3} />
          <ChartBox>
            <BarChart data={analytics.trends}>
              <CartesianGrid stroke="rgba(160,160,184,0.12)" vertical={false} />
              <XAxis dataKey="label" tick={{ fill: "#A0A0B8", fontSize: 11 }} tickLine={false} axisLine={false} />
              <YAxis tick={{ fill: "#A0A0B8", fontSize: 11 }} tickLine={false} axisLine={false} />
              <Tooltip contentStyle={tooltipStyle} />
              <Legend iconType="circle" iconSize={8} />
              <Bar name="Calls" dataKey="sessions" fill="#00D4AA" radius={[6, 6, 0, 0]} />
              <Bar name="New members" dataKey="users" fill="#EC4899" radius={[6, 6, 0, 0]} />
              <Bar name="Reports" dataKey="reports" fill="#F97316" radius={[6, 6, 0, 0]} />
            </BarChart>
          </ChartBox>
        </div>

        <div className="panel">
          <PanelHeader title="Right now" subtitle="Who is here and what waits for you" icon={Radio} />
          <InfoList rows={[
            ["Looking for a call", formatNumber(analytics.rightNow.searching)],
            ["In a call", formatNumber(analytics.rightNow.calls)],
            ["Photos to review", formatNumber(analytics.rightNow.photosWaiting)],
            ["Verifications to check", formatNumber(analytics.rightNow.selfiesWaiting)],
            ["Open reports", formatNumber(analytics.safety.openReports)],
            ["Possible scams", formatNumber(analytics.rightNow.possibleScams)],
            ["Camera checks", formatNumber(analytics.rightNow.callChecks)],
            ["Open appeals", formatNumber(analytics.rightNow.openAppeals)],
          ]} />
        </div>
      </section>

      <section className="three-column-grid">
        <BreakdownPanel title="Geographic distribution" icon={MapPin} items={analytics.growth.regions} />
        <BreakdownPanel title="Top interests" icon={Compass} items={analytics.topInterests} />
        <BreakdownPanel title="From like to chat" icon={Heart} items={analytics.datingFunnel.steps} />
      </section>
    </div>
  );
}

function UsersView({
  users,
  allUsers,
  selectedUser,
  filters,
  regions,
  page,
  totalPages,
  role,
  onFilterChange,
  onPageChange,
  onSelect,
  onAction,
  onMessage,
}: {
  users: AdminUser[];
  allUsers: AdminUser[];
  selectedUser: AdminUser | null;
  filters: Record<string, string>;
  regions: string[];
  page: number;
  totalPages: number;
  role: AdminRole;
  onFilterChange: (key: string, value: string) => void;
  onPageChange: (page: number) => void;
  onSelect: (id: string) => void;
  onAction: (id: string, name: string, action: string) => void;
  onMessage: OnMessage;
}) {
  return (
    <div className="view-stack">
      <FilterBar>
        <SearchField value={filters.query} onChange={(value) => onFilterChange("query", value)} placeholder="Search every member by name, email, phone or ID" />
        <Select label="Status" value={filters.status} onChange={(value) => onFilterChange("status", value)} options={["all", "active", "suspended", "banned", "deleted"]} />
        <Select label="Verification" value={filters.verification} onChange={(value) => onFilterChange("verification", value)} options={["all", "none", "pending", "verified", "rejected"]} />
        <Select label="Country" value={filters.region} onChange={(value) => onFilterChange("region", value)} options={["all", ...regions]} />
        <Select label="Trust from" value={filters.minTrust} onChange={(value) => onFilterChange("minTrust", value)} options={["0", "40", "55", "75", "90"]} />
        <Select label="Sort" value={filters.sort} onChange={(value) => onFilterChange("sort", value)} options={[["createdAt", "Newest"], ["trustScore", "Trust"]]} />
      </FilterBar>

      <section className="split-grid">
        <div className="panel table-panel">
          <PanelHeader title="Members" subtitle={allUsers.length >= 100 ? "The newest 100 that match. Search to find others" : `${allUsers.length} found`} icon={Users} />
          <DataTable
            headers={["User", "Status", "Verification", "Trust", "Region", "Joined"]}
            rows={users.map((user) => [
              <button key="user" className="link-cell" type="button" onClick={() => onSelect(user.id)}><UserCell user={user} /></button>,
              <Badge key="status" label={user.status} tone={user.status === "active" ? "success" : "danger"} />,
              <Badge key="verification" label={user.verificationStatus} tone={user.verificationStatus === "verified" ? "success" : user.verificationStatus === "pending" ? "warning" : "neutral"} />,
              <TrustMeter key="trust" value={user.trustScore} />,
              <span key="region">{user.region}</span>,
              <span key="joined">{formatDate(user.createdAt)}</span>,
            ])}
          />
          <Pagination page={page} totalPages={totalPages} onPageChange={onPageChange} />
        </div>

        {selectedUser ? <div className="panel detail-panel">
          <PanelHeader title="User detail" subtitle={selectedUser.email} icon={UserCog} />
          <div className="detail-hero">
            <div className="avatar large">{initials(selectedUser.name)}</div>
            <div>
              <h2>{selectedUser.name}{selectedUser.age ? `, ${selectedUser.age}` : ""}</h2>
              <p>{selectedUser.location}</p>
              <div className="badge-row">
                <Badge label={selectedUser.status} tone={selectedUser.status === "active" ? "success" : "danger"} />
                <Badge label={selectedUser.riskLevel} tone={riskTone(selectedUser.riskLevel)} />
              </div>
            </div>
          </div>
          <InfoList rows={[
            ["Joined", formatDate(selectedUser.createdAt)],
            ["Last sign-in", formatDate(selectedUser.lastLoginAt)],
            ["Plan", capitalize(selectedUser.subscription)],
            ["Phone", selectedUser.phone || "None"],
          ]} />
          <SectionTitle title="Profile" />
          {selectedUser.profile.media.length > 0 && (
            <div className="photo-strip">
              {selectedUser.profile.media.map((url) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img key={url} src={url} alt={`${selectedUser.name} in their profile`} loading="lazy" />
              ))}
            </div>
          )}
          <p className="body-copy">{selectedUser.profile.bio || "No text yet"}</p>
          {selectedUser.profile.prompts.map((item) => <p className="body-copy" key={item.prompt}><strong>{item.prompt}</strong> {item.answer}</p>)}
          <div className="chip-row">{selectedUser.profile.interests.map((interest) => <span className="chip" key={interest}>{interest}</span>)}</div>

          <SectionTitle title="Restrictions" />
          <div className="mini-grid">
            <BooleanTile label="Live" enabled={selectedUser.restrictions.canLiveMatch} />
            <BooleanTile label="Messaging" enabled={selectedUser.restrictions.canMessage} />
            <BooleanTile label="Likes" enabled={selectedUser.restrictions.canLike} />
            <BooleanTile label="Verification" enabled={!selectedUser.restrictions.requiresVerification} />
          </div>

          <SectionTitle title="Wallet and activity" />
          <div className="mini-grid">
            <InfoTile label="Balance" value={`${formatNumber(selectedUser.wallet.balance)} delt`} />
            <InfoTile label="Reports against" value={String(selectedUser.reportsAgainst.length)} />
            <InfoTile label="Reports filed" value={String(selectedUser.reportsFiled.length)} />
            <InfoTile label="Photos" value={String(selectedUser.profile.media.length)} />
          </div>

          <SectionTitle title="Notes and warnings" />
          <div className="timeline">
            {selectedUser.notes.length ? selectedUser.notes.map((note) => <TimelineItem key={note.id} label={note.kind === "warning" ? "Warning sent" : "Note"} detail={`${note.body} (${note.author} - ${formatDate(note.createdAt)})`} />) : <span className="muted">Nothing yet</span>}
          </div>

          <div className="action-grid">
            <ActionButton disabled={!canTakeUserAction(role)} icon={FileText} label="Add note" onClick={() => onMessage(selectedUser.id, selectedUser.name, "note")} />
            <ActionButton disabled={!canTakeUserAction(role)} icon={AlertTriangle} label="Warn" onClick={() => onMessage(selectedUser.id, selectedUser.name, "warning")} />
            <ActionButton disabled={!canTakeUserAction(role) || selectedUser.status !== "active"} icon={Clock3} label="Suspend" onClick={() => onAction(selectedUser.id, selectedUser.name, "suspend")} />
            <ActionButton disabled={!canTakeUserAction(role) || ["banned", "deleted"].includes(selectedUser.status)} icon={Ban} label="Ban" onClick={() => onAction(selectedUser.id, selectedUser.name, "ban")} tone="danger" />
            <ActionButton disabled={!canTakeUserAction(role) || !["suspended", "banned"].includes(selectedUser.status)} icon={CheckCircle2} label="Reopen" onClick={() => onAction(selectedUser.id, selectedUser.name, "lift_suspension")} />
          </div>
        </div> : <EmptyDetail title="No user selected" body="No users matched this view yet" icon={UserCog} />}
      </section>
    </div>
  );
}

function ReportsView({
  reports,
  selectedReport,
  selectedIds,
  filters,
  categories,
  role,
  onFilterChange,
  onSelect,
  onToggle,
  onBulk,
  onAction,
  onMessage,
  onOpenMember,
}: {
  reports: AdminReport[];
  selectedReport: AdminReport | null;
  selectedIds: string[];
  filters: Record<string, string>;
  categories: string[];
  role: AdminRole;
  onFilterChange: (key: string, value: string) => void;
  onSelect: (id: string) => void;
  onToggle: (id: string) => void;
  onBulk: (action: "assign" | "dismiss") => void;
  onAction: (id: string, action: string) => void;
  onMessage: OnMessage;
  onOpenMember: (id: string) => void;
}) {
  return (
    <div className="view-stack">
      <section className="metric-grid compact">
        <Metric icon={Flag} label="Open reports" value={String(reports.filter((report) => report.status === "open").length)} detail="Awaiting triage" tone="danger" />
        <Metric icon={AlertTriangle} label="Critical" value={String(reports.filter((report) => report.severity === "critical").length)} detail="Human review" tone="warning" />
        <Metric icon={Clock3} label="In review" value={String(reports.filter((report) => report.status === "in_review").length)} detail="Someone is on it" tone="live" />
      </section>

      <FilterBar>
        <Select label="Status" value={filters.status} onChange={(value) => onFilterChange("status", value)} options={["all", "open", "in_review", "resolved", "dismissed"]} />
        <Select label="Severity" value={filters.severity} onChange={(value) => onFilterChange("severity", value)} options={["all", "low", "medium", "high", "critical"]} />
        <Select label="Kind" value={filters.category} onChange={(value) => onFilterChange("category", value)} options={["all", ...categories]} />
        <Select value={filters.sort} onChange={(value) => onFilterChange("sort", value)} options={["priority", ["createdAt", "Newest"], "status", "severity"]} label="Sort" />
        <button className="secondary-action" type="button" disabled={!selectedIds.length || !canModerate(role)} onClick={() => onBulk("assign")}><UserCog size={18} />Assign</button>
        <button className="secondary-action" type="button" disabled={!selectedIds.length || !canModerate(role)} onClick={() => onBulk("dismiss")}><XCircle size={18} />Dismiss</button>
      </FilterBar>

      <section className="split-grid">
        <div className="panel table-panel">
          <PanelHeader title="Report queue" subtitle={`${reports.length} visible cases`} icon={Flag} />
          <DataTable
            headers={["", "Category", "Priority", "Severity", "Status", "Assigned", "Reported"]}
            rows={reports.map((report) => [
              <input key="check" type="checkbox" aria-label={`Select the report about ${report.reportedName}`} checked={selectedIds.includes(report.id)} onChange={() => onToggle(report.id)} />,
              <button key="category" className="link-cell" type="button" onClick={() => onSelect(report.id)}><strong>{humanize(report.category)}</strong><small>{report.reportedName}</small></button>,
              <strong key="priority">{report.priority}</strong>,
              <Badge key="severity" label={report.severity} tone={severityTone(report.severity)} />,
              <Badge key="status" label={humanize(report.status)} tone={report.status === "open" ? "warning" : report.status === "resolved" ? "success" : "live"} />,
              <span key="assigned">{report.assignedTo}</span>,
              <span key="reported">{formatDate(report.createdAt)}</span>,
            ])}
          />
        </div>
        {selectedReport ? <ReportDetail report={selectedReport} role={role} onAction={onAction} onMessage={onMessage} onOpenMember={onOpenMember} /> : <EmptyDetail title="No report selected" body="No reports matched this view yet" icon={ShieldAlert} />}
      </section>
    </div>
  );
}

function MediaPlayer({ url, mediaType, by }: { url: string; mediaType: MediaReviewItem["mediaType"]; by: string }) {
  if (mediaType === "chat_audio") return <audio src={url} controls aria-label={`Voice message from ${by}`} />;
  if (mediaType.endsWith("video")) return <video className="media-full" src={url} controls />;
  // eslint-disable-next-line @next/next/no-img-element
  return <img className="media-full" src={url} alt={`Uploaded by ${by}`} />;
}

/** What a member deleted while this report needed it. Nobody else can see it any more. */
function KeptEvidence({ kept: { account, media }, by }: { kept: NonNullable<AdminReport["kept"]>; by: string }) {
  const rows: Array<[string, string | undefined]> = account ? [
    ["Name", account.name],
    ["Email", account.email],
    ["Phone", account.phone],
    ["Date of birth", account.dateOfBirth?.slice(0, 10)],
    ["Gender", account.gender && humanize(account.gender)],
    ["Place", account.place],
    ["About them", account.bio],
    ...(account.prompts ?? []).map((prompt): [string, string] => [prompt.question, prompt.answer]),
    ["Joined", account.joinedAt && formatDate(account.joinedAt)],
    ["Deleted their account", formatDate(account.deletedAt)],
  ] : [];
  const fromCalls = media.filter((item) => item.mediaType === "call_check");
  const deleted = media.filter((item) => item.mediaType !== "call_check");
  return (
    <>
      {fromCalls.length > 0 && <SectionTitle title="From the camera check on a call" />}
      {fromCalls.map((item) => <MediaPlayer key={item.url} url={item.url} mediaType={item.mediaType} by={by} />)}
      {(account || deleted.length > 0) && <SectionTitle title="Kept after it was deleted" />}
      <InfoList rows={rows.filter((row): row is [string, string] => Boolean(row[1]))} />
      {deleted.map((item) => <MediaPlayer key={item.url} url={item.url} mediaType={item.mediaType} by={by} />)}
    </>
  );
}

function ReportDetail({ report, role, onAction, onMessage, onOpenMember }: { report: AdminReport; role: AdminRole; onAction: (id: string, action: string) => void; onMessage: OnMessage; onOpenMember: (id: string) => void }) {
  return (
    <div className="panel detail-panel">
      <PanelHeader title="Report detail" subtitle={report.id} icon={ShieldAlert} />
      <div className="badge-row">
        <Badge label={report.severity} tone={severityTone(report.severity)} />
        <Badge label={humanize(report.status)} tone={report.status === "resolved" ? "success" : "warning"} />
        <Badge label={`Priority ${report.priority}`} tone="accent" />
      </div>
      <SectionTitle title="People" />
      <InfoList rows={[["Reporter", report.reporterName], ...(report.samePhone?.length ? [["Same phone, also reported", report.samePhone.join(", ")] as [string, string]] : []), ["Reported user", report.reportedName], ["Assigned", report.assignedTo || "Nobody yet"], ["Reported", formatDate(report.createdAt)], ...(report.ncmec ? [["Reported to NCMEC", `${report.ncmec.number}, ${formatDate(report.ncmec.at)}`] as [string, string]] : [])]} />
      <SectionTitle title="Description" />
      <p className="body-copy">{report.description}</p>
      <SectionTitle title="Evidence" />
      <div className="chip-row">{report.evidenceMediaIds.length ? report.evidenceMediaIds.map((id) => <span className="chip" key={id}>{id}</span>) : <span className="muted">No evidence media</span>}</div>
      <SectionTitle title="Context" />
      <div className="timeline">
        {report.context.messages.map((message, index) => (
          <Fragment key={`${message.createdAt}-${index}`}>
            <TimelineItem label={message.author} detail={`${message.body} - ${formatDate(message.createdAt)}`} />
            {message.media?.map((item) => <MediaPlayer key={item.url} url={item.url} mediaType={item.mediaType} by={message.author} />)}
          </Fragment>
        ))}
        </div>
      {report.kept && <KeptEvidence kept={report.kept} by={report.reportedName} />}
      {report.signIns && (
        <>
          <SectionTitle title="Sign-in addresses" />
          <div className="timeline">
            {report.signIns.length
              ? report.signIns.map((item) => <TimelineItem key={item.at} label={item.ip} detail={new Date(item.at).toISOString().replace("T", " ").slice(0, 19) + " UTC"} />)
              : <span className="muted">None in the last 90 days</span>}
          </div>
        </>
      )}
      <SectionTitle title="What was done" />
      <div className="timeline">
        {report.timeline.map((entry, index) => <TimelineItem key={`${entry.createdAt}-${index}`} label={entry.label} detail={historyDetail(entry)} />)}
      </div>
      <div className="action-grid">
        <ActionButton disabled={!canModerate(role)} icon={UserCog} label="Assign" onClick={() => onAction(report.id, "assign")} />
        <ActionButton disabled={!canModerate(role)} icon={AlertTriangle} label="Escalate" onClick={() => onAction(report.id, "escalate")} />
        <ActionButton disabled={!canModerate(role)} icon={Bell} label="Warn" onClick={() => onMessage(report.reportedUserId, report.reportedName, "warning")} />
        <ActionButton icon={Users} label="Open member" onClick={() => onOpenMember(report.reportedUserId)} />
        <ActionButton disabled={!canModerate(role)} icon={Ban} label="Suspend" onClick={() => onAction(report.id, "suspend_user")} tone="danger" />
        <ActionButton disabled={!canModerate(role)} icon={CheckCircle2} label="Resolve" onClick={() => onAction(report.id, "resolve")} />
        <ActionButton disabled={!canModerate(role)} icon={XCircle} label="Dismiss" onClick={() => onAction(report.id, "dismiss")} />
        <ActionButton disabled={!canModerate(role)} icon={ShieldAlert} label="Reported to NCMEC" onClick={() => onAction(report.id, "sent_to_ncmec")} />
      </div>
    </div>
  );
}

function CasesView({
  cases,
  selectedCase,
  status,
  role,
  onStatusChange,
  onSelect,
  onAction,
  onOpenMember,
}: {
  cases: ModerationCase[];
  selectedCase: ModerationCase | null;
  status: string;
  role: AdminRole;
  onStatusChange: (status: string) => void;
  onSelect: (reportId: string) => void;
  onAction: (id: string, action: string) => void;
  onOpenMember: (id: string) => void;
}) {
  return (
    <div className="view-stack">
      <FilterBar>
        <Select label="Status" value={status} onChange={onStatusChange} options={["all", "new", "assigned", "resolved"]} />
      </FilterBar>
      <section className="split-grid">
        <div className="panel table-panel">
          <PanelHeader title="Moderation cases" subtitle="Workflow and assignment" icon={ListChecks} />
          <DataTable
            headers={["Case", "Workflow", "Severity", "Assigned", "Opened"]}
            rows={cases.map((item) => [
              <button key="case" className="link-cell" type="button" onClick={() => onSelect(item.reportId)}><strong>{humanize(item.category)}</strong><small>{item.id}</small></button>,
              <Badge key="status" label={humanize(item.status)} tone={item.status === "resolved" ? "success" : "live"} />,
              <Badge key="severity" label={item.severity} tone={severityTone(item.severity)} />,
              <span key="assigned">{item.assignedTo}</span>,
              <span key="opened">{formatDate(item.createdAt)}</span>,
            ])}
          />
        </div>
        {selectedCase ? <div className="panel detail-panel">
          <PanelHeader title="Case controls" subtitle={selectedCase.id} icon={Shield} />
          <InfoList rows={[["Report", selectedCase.reportId], ["Target user", selectedCase.targetUserId], ["Assigned", selectedCase.assignedTo || "Nobody yet"]]} />
          <SectionTitle title="Workflow timeline" />
          <div className="timeline">
            {selectedCase.history.map((entry, index) => <TimelineItem key={`${entry.createdAt}-${index}`} label={entry.label} detail={historyDetail(entry)} />)}
          </div>
          <div className="action-grid">
            <ActionButton disabled={!canModerate(role)} icon={UserCog} label="Assign" onClick={() => onAction(selectedCase.reportId, "assign")} />
            <ActionButton disabled={!canModerate(role)} icon={AlertTriangle} label="Escalate" onClick={() => onAction(selectedCase.reportId, "escalate")} />
            <ActionButton disabled={!canModerate(role)} icon={CheckCircle2} label="Resolve" onClick={() => onAction(selectedCase.reportId, "resolve")} />
            <ActionButton icon={Users} label="Open member" onClick={() => onOpenMember(selectedCase.targetUserId)} />
          </div>
        </div> : <EmptyDetail title="No case selected" body="No moderation cases matched this view yet" icon={Shield} />}
      </section>
    </div>
  );
}

function SessionsView({
  sessions,
  selectedSession,
  filters,
  regions,
  interests,
  onFilterChange,
  onSelect,
}: {
  sessions: LiveSession[];
  selectedSession: LiveSession | null;
  filters: { query: string; status: string; region: string; interest: string; reportedOnly: boolean };
  regions: string[];
  interests: string[];
  onFilterChange: (key: string, value: string | boolean) => void;
  onSelect: (id: string) => void;
}) {
  return (
    <div className="view-stack">
      <FilterBar>
        <SearchField value={filters.query} onChange={(value) => onFilterChange("query", value)} placeholder="Search session or user ID" />
        <Select label="Status" value={filters.status} onChange={(value) => onFilterChange("status", value)} options={["all", "active", "completed", "timeout", "cancelled"]} />
        <Select label="Country" value={filters.region} onChange={(value) => onFilterChange("region", value)} options={["all", ...regions]} />
        <Select label="Interest" value={filters.interest} onChange={(value) => onFilterChange("interest", value)} options={["all", ...interests]} />
        <label className="check-filter"><input type="checkbox" checked={filters.reportedOnly} onChange={(event) => onFilterChange("reportedOnly", event.target.checked)} /> Reported</label>
      </FilterBar>
      <section className="split-grid">
        <div className="panel table-panel">
          <PanelHeader title="Live sessions" subtitle="Active and recent session review" icon={Video} />
          <DataTable
            headers={["Session", "Status", "Region", "Interest", "Billing", "Duration", "Reported"]}
            rows={sessions.map((session) => [
              <button key="session" className="link-cell" type="button" onClick={() => onSelect(session.sessionId)}><strong>{session.sessionId}</strong><small>{session.roomName}</small></button>,
              <Badge key="status" label={session.status} tone={session.status === "active" ? "live" : session.status === "timeout" ? "warning" : "neutral"} />,
              <span key="region">{session.region}</span>,
              <span key="interest">{session.interest}</span>,
              <Badge key="billing" label={session.billingStatus} tone={session.billingStatus === "settled" ? "success" : session.billingStatus === "failed" ? "danger" : "delt"} />,
              <span key="duration">{formatDuration(session.durationSeconds)}</span>,
              <span key="reported">{session.reported ? "Yes" : "No"}</span>,
            ])}
          />
        </div>
        {selectedSession ? <div className="panel detail-panel">
          <PanelHeader title="Session detail" subtitle={selectedSession.sessionId} icon={Radio} />
          <InfoList rows={[["Room", selectedSession.roomName], ["Participants", selectedSession.participantNames.join(", ")], ["Started", selectedSession.startedAt ? formatDate(selectedSession.startedAt) : "n/a"], ["Ended", selectedSession.endedAt ? formatDate(selectedSession.endedAt) : "n/a"]]} />
        </div> : <EmptyDetail title="No session selected" body="No live sessions matched this view yet" icon={Radio} />}
      </section>
    </div>
  );
}

function MediaView({
  media,
  selectedMedia,
  filters,
  selectedIds,
  role,
  onFilterChange,
  onSelect,
  onToggle,
  onAction,
  onOpenMember,
}: {
  media: MediaReviewItem[];
  selectedMedia: MediaReviewItem | null;
  filters: Record<string, string>;
  selectedIds: string[];
  role: AdminRole;
  onFilterChange: (key: string, value: string) => void;
  onSelect: (id: string) => void;
  onToggle: (id: string) => void;
  onAction: (ids: string[], status: MediaReviewItem["status"]) => void;
  onOpenMember: (id: string) => void;
}) {
  const canAct = canModerate(role);

  return (
    <div className="view-stack">
      <FilterBar>
        <Select label="Status" value={filters.status} onChange={(value) => onFilterChange("status", value)} options={["all", "pending", "approved", "rejected", "flagged"]} />
        <Select label="Kind" value={filters.type} onChange={(value) => onFilterChange("type", value)} options={["all", "profile_image", "profile_video", "verification_selfie", "verification_video", "chat_image", "chat_video", "chat_audio", "report_evidence"]} />
        <button className="secondary-action" type="button" disabled={!selectedIds.length || !canAct} onClick={() => onAction(selectedIds, "approved")}><Check size={18} />Approve</button>
        <button className="secondary-action" type="button" disabled={!selectedIds.length || !canAct} onClick={() => onAction(selectedIds, "rejected")}><XCircle size={18} />Reject</button>
      </FilterBar>
      <section className="split-grid">
        <div className="panel table-panel">
          <PanelHeader title="Media queue" subtitle="Profile, verification, chat, and evidence media" icon={Image} />
          {media.length === 0 && <p className="muted">Nothing here.</p>}
          <div className="media-grid">
            {media.map((item) => (
              <article className={selectedMedia?.id === item.id ? "media-card active" : "media-card"} key={item.id}>
                <input type="checkbox" checked={selectedIds.includes(item.id)} onChange={() => onToggle(item.id)} aria-label={`Select ${item.id}`} />
                <button type="button" onClick={() => onSelect(item.id)}>
                  <span className="media-thumb" style={{ background: item.thumbnail }} />
                  <strong>{capitalize(humanize(item.mediaType))}</strong>
                  <small>{item.userName}</small>
                  <Badge label={item.status} tone={item.status === "approved" ? "success" : item.status === "rejected" ? "danger" : item.status === "flagged" ? "warning" : "live"} />
                </button>
              </article>
            ))}
          </div>
        </div>
        {selectedMedia ? <div className="panel detail-panel">
          <PanelHeader title="Review media" subtitle={selectedMedia.id} icon={ShieldCheck} />
          {!selectedMedia.url ? (
            <div className="media-viewer" style={{ background: selectedMedia.thumbnail }}>
              <span>{initials(selectedMedia.userName)}</span>
            </div>
          ) : (
            <MediaPlayer url={selectedMedia.url} mediaType={selectedMedia.mediaType} by={selectedMedia.userName} />
          )}
          <InfoList rows={[["User", selectedMedia.userName], ["Kind", capitalize(humanize(selectedMedia.mediaType))], ["Source", selectedMedia.source], ["Submitted", formatDate(selectedMedia.submittedAt)]]} />
          <SectionTitle title="Guideline" />
          <p className="body-copy">{selectedMedia.guideline}</p>
          {selectedMedia.steps && (
            <>
              <SectionTitle title="They were asked to" />
              <ol className="body-copy">
                {selectedMedia.steps.map((step) => <li key={step}>{step}</li>)}
              </ol>
            </>
          )}
          <SamePhotos owners={selectedMedia.sameOn} />
          {selectedMedia.otherPhotos.length > 0 && (
            <>
              <SectionTitle title={selectedMedia.verifiedMember ? "Their checked photos" : "Their profile photos"} />
              <div className="photo-strip">
                {selectedMedia.otherPhotos.map((url) => (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img key={url} src={url} alt={`${selectedMedia.userName} in their profile`} />
                ))}
              </div>
            </>
          )}
          <SectionTitle title="Reviewer notes" />
          <div className="timeline">
            {selectedMedia.notes.map((note) => <TimelineItem key={note.id} label={note.author} detail={`${note.body} - ${formatDate(note.createdAt)}`} />)}
          </div>
          <div className="action-grid">
            <ActionButton disabled={!canAct} icon={CheckCircle2} label="Approve" onClick={() => onAction([selectedMedia.id], "approved")} />
            <ActionButton disabled={!canAct} icon={XCircle} label="Reject" onClick={() => onAction([selectedMedia.id], "rejected")} tone="danger" />
            <ActionButton disabled={!canAct} icon={AlertTriangle} label="Escalate" onClick={() => onAction([selectedMedia.id], "flagged")} />
            <ActionButton icon={Users} label="Open member" onClick={() => onOpenMember(selectedMedia.userId)} />
          </div>
        </div> : <EmptyDetail title="No media selected" body="No media items matched this view yet" icon={ShieldCheck} />}
      </section>
    </div>
  );
}

/** People who behave like scammers, or very differently from everyone else. Nothing happens to them until someone decides here. */
function ScamView({ risks, onDecide, onOpenMember }: { risks: ScamRisk[]; onDecide: (id: string, isScam: boolean) => void; onOpenMember: (id: string) => void }) {
  const [selectedId, setSelectedId] = useState("");
  const selected = risks.find((risk) => risk.userId === selectedId) ?? risks[0];
  if (!selected) {
    return <EmptyDetail title="Possible scams" body="Nobody looks like a scammer right now" icon={ShieldCheck} />;
  }
  return (
    <section className="split-grid">
      <div className="panel table-panel">
        <PanelHeader title="Possible scams" subtitle="Most suspicious first. Nothing is limited until you decide" icon={ShieldAlert} />
        <DataTable
          headers={["User", "Suspicion", "Main reason"]}
          rows={risks.map((risk) => [
            <button key="user" className="link-cell" type="button" onClick={() => setSelectedId(risk.userId)}><strong>{risk.userName}</strong><small>{risk.verified ? "Verified" : "Not verified"}</small></button>,
            <Badge key="score" label={`${risk.score} of 100`} tone={risk.score >= 80 ? "danger" : "warning"} />,
            <span key="reason" className="wrap-cell">{risk.signs[0]?.text}</span>,
          ])}
        />
      </div>
      <div className="panel detail-panel">
        <PanelHeader title="Why" subtitle={selected.userName} icon={AlertTriangle} />
        <div className="timeline">
          {selected.signs.map((sign) => <TimelineItem key={sign.code} label={sign.text} detail={`+${sign.points}`} />)}
        </div>
        {selected.messages.length > 0 && (
          <>
            <SectionTitle title="What they wrote" />
            <div className="timeline">
              {selected.messages.map((message) => <TimelineItem key={message.createdAt + message.text} label={message.text} detail={formatDate(message.createdAt)} />)}
            </div>
          </>
        )}
        <SamePhotos owners={selected.samePhotos} />
        <div className="action-grid">
          <ActionButton icon={CheckCircle2} label="Not a scam" onClick={() => onDecide(selected.userId, false)} />
          <ActionButton icon={XCircle} label="Suspend" onClick={() => onDecide(selected.userId, true)} tone="danger" />
          <ActionButton icon={Users} label="Open member" onClick={() => onOpenMember(selected.userId)} />
        </div>
      </div>
    </section>
  );
}

/** Calls where a phone may have seen nudity on its own camera. Nobody else knows, and nothing happens, until someone decides here. */
function CallCheckView({ checks, onDecide, onOpenMember }: { checks: CallCheck[]; onDecide: (check: CallCheck, nudity: boolean) => void; onOpenMember: (id: string) => void }) {
  const [selectedId, setSelectedId] = useState("");
  const [shownId, setShownId] = useState("");
  const selected = checks.find((check) => check.id === selectedId) ?? checks[0];
  if (!selected) {
    return <EmptyDetail title="Camera checks on calls" body="No calls to look at right now" icon={ShieldCheck} />;
  }
  return (
    <section className="split-grid">
      <div className="panel table-panel">
        <PanelHeader title="Camera checks on calls" subtitle="A phone may have seen nudity on its own camera. Nothing happens until you decide" icon={Video} />
        <DataTable
          headers={["User", "Call with", "How sure", "When"]}
          rows={checks.map((check) => [
            <button key="user" className="link-cell" type="button" onClick={() => setSelectedId(check.id)}><strong>{check.userName}</strong></button>,
            <span key="other">{check.otherName || "A deleted account"}</span>,
            <Badge key="score" label={percent(check.score)} tone="warning" />,
            <span key="when">{formatDate(check.createdAt)}</span>,
          ])}
        />
      </div>
      <div className="panel detail-panel">
        <PanelHeader title="Picture" subtitle={`${selected.userName}'s own camera`} icon={AlertTriangle} />
        {shownId === selected.id
          ? <MediaPlayer url={selected.url} mediaType="call_check" by={selected.userName} />
          : <>
              <p className="body-copy">It may show nudity, so it is hidden until you open it.</p>
              <button className="secondary-action" type="button" onClick={() => setShownId(selected.id)}>Show picture</button>
            </>}
        <p className="body-copy">If someone looks under 18, open a report, report it to NCMEC, and then mark that there.</p>
        <div className="action-grid">
          <ActionButton icon={CheckCircle2} label="No nudity" onClick={() => onDecide(selected, false)} />
          <ActionButton icon={XCircle} label="Open report" onClick={() => onDecide(selected, true)} tone="danger" disabled={shownId !== selected.id} />
          <ActionButton icon={Users} label="Open member" onClick={() => onOpenMember(selected.userId)} />
        </div>
      </div>
    </section>
  );
}

function SamePhotos({ owners }: { owners: PhotoOwner[] }) {
  if (!owners.length) return null;
  return (
    <>
      <SectionTitle title="Same photo on other accounts" />
      {owners.map((owner) => (
        <div key={owner.userId}>
          <p className="body-copy">
            {owner.name || "No name"}{owner.verified ? ", verified" : ""}{owner.closed ? ", account closed" : ""}{owner.hadItFirst ? ", had it first" : ", added it later"}
          </p>
          <div className="photo-strip">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={owner.copyOf} alt="On this account" />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={owner.url} alt={`On ${owner.name}'s account`} />
          </div>
        </div>
      ))}
    </>
  );
}

function TrustView({
  data,
  selectedScore,
  onSelect,
  onUserAction,
  onScam,
  onCallCheck,
  onOpenMember,
}: {
  data: AdminDataset;
  selectedScore: TrustScoreRecord | null;
  onSelect: (id: string) => void;
  onUserAction: (id: string, name: string, action: string) => void;
  onScam: (id: string, isScam: boolean) => void;
  onCallCheck: (check: CallCheck, nudity: boolean) => void;
  onOpenMember: (id: string) => void;
}) {
  const distribution = [
    { label: "0-39", users: data.trustScores.filter((score) => score.score < 40).length },
    { label: "40-54", users: data.trustScores.filter((score) => score.score >= 40 && score.score < 55).length },
    { label: "55-74", users: data.trustScores.filter((score) => score.score >= 55 && score.score < 75).length },
    { label: "75-100", users: data.trustScores.filter((score) => score.score >= 75).length },
  ];

  return (
    <div className="view-stack">
      <CallCheckView checks={data.callChecks} onDecide={onCallCheck} onOpenMember={onOpenMember} />
      <ScamView risks={data.scamRisks} onDecide={onScam} onOpenMember={onOpenMember} />
      <section className="content-grid">
        <div className="panel chart-panel">
          <PanelHeader title="Trust distribution" subtitle="Current user risk bands" icon={ShieldCheck} />
          <ChartBox>
            <BarChart data={distribution}>
              <CartesianGrid stroke="rgba(160,160,184,0.12)" vertical={false} />
              <XAxis dataKey="label" tick={{ fill: "#A0A0B8", fontSize: 11 }} tickLine={false} axisLine={false} />
              <YAxis tick={{ fill: "#A0A0B8", fontSize: 11 }} tickLine={false} axisLine={false} />
              <Tooltip contentStyle={tooltipStyle} />
              <Bar dataKey="users" fill="#EC4899" radius={[6, 6, 0, 0]} />
            </BarChart>
          </ChartBox>
        </div>
        <BreakdownPanel title="Safety analytics" icon={AlertTriangle} items={data.analytics.safety.categoryBreakdown} />
      </section>

      <section className="split-grid">
        <div className="panel table-panel">
          <PanelHeader title="Trust score management" subtitle="Lowest scores first" icon={Gauge} />
          <DataTable
            headers={["User", "Score", "Risk", "Live", "Messages", "Review"]}
            rows={data.trustScores.map((score) => [
              <button key="user" className="link-cell" type="button" onClick={() => onSelect(score.userId)}><strong>{score.userName}</strong><small>{score.userId}</small></button>,
              <TrustMeter key="score" value={score.score} />,
              <Badge key="risk" label={score.riskLevel} tone={riskTone(score.riskLevel)} />,
              <span key="live">{score.restrictions.canLiveMatch ? "Allowed" : "Disabled"}</span>,
              <span key="message">{score.restrictions.canMessage ? "Allowed" : "Disabled"}</span>,
              <span key="review">{score.restrictions.requiresVerification ? "Required" : "Clear"}</span>,
            ])}
          />
        </div>
        {selectedScore ? <div className="panel detail-panel">
          <PanelHeader title="Score detail" subtitle={selectedScore.userName} icon={ShieldAlert} />
          <TrustMeter value={selectedScore.score} large />
          <SectionTitle title="Factors" />
          <div className="timeline">
            {selectedScore.factors.map((factor) => <TimelineItem key={factor.label} label={factor.impact ? `${factor.label} ${factor.impact > 0 ? "+" : ""}${factor.impact}` : factor.label} detail={factor.detail} />)}
          </div>
          <div className="action-grid">
            <ActionButton icon={Users} label="Open member" onClick={() => onOpenMember(selectedScore.userId)} />
            <ActionButton icon={Clock3} label="Suspend" onClick={() => onUserAction(selectedScore.userId, selectedScore.userName, "suspend")} tone="danger" />
          </div>
        </div> : <EmptyDetail title="No trust record selected" body="No trust score records are available yet" icon={ShieldAlert} />}
      </section>
    </div>
  );
}

function ProfitEstimate({ analytics }: { analytics: AdminDataset["analytics"] }) {
  const [deductions, setDeductions] = useState("");
  const [minuteCost, setMinuteCost] = useState("");
  const [otherCosts, setOtherCosts] = useState("");
  const minutes = analytics.liveMatchFunnel.participantMinutes30d;
  const sales = analytics.revenue.month;
  const ready = [deductions, minuteCost, otherCosts].every(
    (value) => value !== "" && Number.isFinite(Number(value)) && Number(value) >= 0,
  ) && Number(deductions) <= 100 && Number.isFinite(minutes);
  const video = minutes * Number(minuteCost);
  const proceeds = sales * (1 - Number(deductions) / 100);
  const profit = proceeds - video - Number(otherCosts);

  return (
    <section className="panel view-stack">
      <PanelHeader title="30-day profit estimate" icon={CircleDollarSign}
        subtitle="Uses USD list prices and completed call durations. Enter your own estimates for the same 30 days. Inputs stay on this screen." />
      <div className="metric-grid compact">
        <label className="field"><span>Store fees and taxes (% of sales)</span>
          <input type="number" min="0" max="100" step="any" value={deductions} onChange={(e) => setDeductions(e.target.value)} />
        </label>
        <label className="field"><span>Video cost per participant minute ($)</span>
          <input type="number" min="0" step="any" value={minuteCost} onChange={(e) => setMinuteCost(e.target.value)} />
        </label>
        <label className="field"><span>All other operating costs ($)</span>
          <input type="number" min="0" step="any" value={otherCosts} onChange={(e) => setOtherCosts(e.target.value)} />
        </label>
      </div>
      <output aria-live="polite">
        {ready
          ? `Estimated profit ${currency(profit)} · Proceeds ${currency(proceeds)} · Video ${currency(video)} for ${formatNumber(Math.round(minutes))} participant minutes`
          : "Enter all three nonnegative costs, with deductions from 0 to 100%."}
      </output>
    </section>
  );
}

function WalletView({
  analytics,
  wallets,
  selectedWallet,
  query,
  transactionFilter,
  role,
  onQueryChange,
  onTransactionFilterChange,
  onSelect,
  onAction,
  onOpenMember,
}: {
  analytics: AdminDataset["analytics"];
  wallets: WalletSummary[];
  selectedWallet: WalletSummary | null;
  query: string;
  transactionFilter: string;
  role: AdminRole;
  onQueryChange: (query: string) => void;
  onTransactionFilterChange: (filter: string) => void;
  onSelect: (id: string) => void;
  onAction: (id: string) => void;
  onOpenMember: (id: string) => void;
}) {
  const transactions = selectedWallet?.transactions.filter((transaction) => transactionFilter === "all" || transaction.status === transactionFilter || transaction.type === transactionFilter) || [];
  return (
    <div className="view-stack">
      <section className="metric-grid compact">
        <Metric icon={Coins} label="Delts in wallets" value={formatNumber(analytics.revenue.deltsInWallets)} detail={`${formatNumber(analytics.revenue.deltsReserved)} reserved for calls`} tone="delt" />
        <Metric icon={CircleDollarSign} label="Sales in 30 days" value={currency(analytics.revenue.month)} detail="Without refunds, before store fees" tone="success" />
        <Metric icon={Users} label="Plus and Pro members" value={formatNumber(analytics.revenue.subscribers)} detail={`${formatNumber(analytics.revenue.subscribersLeaving)} cancelled and will end`} tone="success" />
        <Metric icon={CircleDollarSign} label="Refunded in 30 days" value={currency(analytics.revenue.refunded)} detail={`${formatNumber(analytics.revenue.refunds)} refunds · ${formatNumber(analytics.revenue.owingMembers)} members owe delts`} tone="accent" />
        <Metric icon={Users} label="Members who bought" value={percent(analytics.revenue.buyerRate)} detail={`${formatNumber(analytics.revenue.purchases)} purchases in 365 days · ${percent(analytics.revenue.repeatBuyerRate)} of buyers bought again`} tone="accent" />
      </section>
      <ProfitEstimate analytics={analytics} />
      <FilterBar>
        <SearchField value={query} onChange={onQueryChange} placeholder="Search wallet by user" />
        <Select label="Transactions" value={transactionFilter} onChange={onTransactionFilterChange} options={["all", "completed", "pending", "failed", "disputed", "refunded", "purchase", "live_video_charge"]} />
      </FilterBar>
      <section className="split-grid">
        <div className="panel table-panel">
          <PanelHeader title="Wallet support" subtitle="Most recently used first" icon={Wallet} />
          <DataTable
            headers={["User", "Balance", "Paid", "Reserved", "Failed", "Disputed"]}
            rows={wallets.map((wallet) => [
              <button key="user" className="link-cell" type="button" onClick={() => onSelect(wallet.userId)}><strong>{wallet.userName}</strong><small>{wallet.userId}</small></button>,
              <span key="balance">{formatNumber(wallet.balance)} delt</span>,
              <span key="paid">{formatNumber(wallet.paidBalance)}</span>,
              <span key="reserved">{formatNumber(wallet.reservedBalance)}</span>,
              <Badge key="failed" label={String(wallet.failedSettlements)} tone={wallet.failedSettlements ? "warning" : "success"} />,
              <Badge key="disputed" label={String(wallet.disputedCharges)} tone={wallet.disputedCharges ? "danger" : "success"} />,
            ])}
          />
        </div>
        {selectedWallet ? <div className="panel detail-panel">
          <PanelHeader title="Wallet detail" subtitle={selectedWallet.userName} icon={Coins} />
          <div className="mini-grid">
            <InfoTile label="Balance" value={`${formatNumber(selectedWallet.balance)} delt`} />
            <InfoTile label="Paid" value={formatNumber(selectedWallet.paidBalance)} />
            <InfoTile label="Bonus" value={formatNumber(selectedWallet.bonusBalance)} />
            <InfoTile label="Spent" value={formatNumber(selectedWallet.lifetimeSpent)} />
          </div>
          <SectionTitle title="Transactions" />
          <div className="stack-list">
            {transactions.map((transaction) => (
              <StatusRow key={transaction.id} label={`${humanize(transaction.type)} ${transaction.amount > 0 ? "+" : ""}${transaction.amount}`} value={`${humanize(transaction.status)} - ${formatDate(transaction.createdAt)}`} tone={transaction.status === "completed" ? "success" : transaction.status === "failed" || transaction.status === "disputed" ? "danger" : "warning"} />
            ))}
          </div>
          <div className="action-grid">
            <ActionButton disabled={!canUseWallet(role)} icon={CircleDollarSign} label="Adjust" onClick={() => onAction(selectedWallet.userId)} />
            <ActionButton icon={Users} label="Open member" onClick={() => onOpenMember(selectedWallet.userId)} />
          </div>
        </div> : <EmptyDetail title="No wallet selected" body="No wallet records matched this view yet" icon={Coins} />}
      </section>
      <section className="three-column-grid">
        <BreakdownPanel title="Purchases by package" icon={Coins} items={analytics.revenue.byPackage} />
        <BreakdownPanel title="Members by plan" icon={Users} items={analytics.revenue.byPlan} />
      </section>
    </div>
  );
}

function AnalyticsView({ data }: { data: AdminDataset }) {
  const { growth, datingFunnel, liveMatchFunnel, operational, trends, safety, ranking, bestHour } = data.analytics;
  return (
    <div className="view-stack">
      <section className="metric-grid overview-grid">
        <Metric icon={Users} label="Profiles filled in" value={percent(growth.profileCompletionRate)} detail={`${percent(growth.verificationRate)} verified`} tone="success" />
        <Metric icon={Calendar} label="Back after a week" value={percent(growth.retentionD7)} detail={`${percent(growth.retentionD1)} next day, ${percent(growth.retentionD30)} after 30 days`} tone="accent" />
        <Metric icon={Heart} label="Chats with an answer" value={percent(datingFunnel.replyRate)} detail={`${formatNumber(datingFunnel.chatsStarted)} chats`} tone="live" />
        <Metric icon={Video} label="Wait for a call" value={unit(liveMatchFunnel.averageWaitSeconds, " s")} detail={`${percent(liveMatchFunnel.matchSuccessRate)} find someone`} tone="live" />
        <Metric icon={Clock3} label="Average call" value={liveMatchFunnel.averageDurationSeconds === null ? "–" : formatDuration(liveMatchFunnel.averageDurationSeconds)} detail={`${percent(liveMatchFunnel.reportRate)} reported`} tone="accent" />
        <Metric icon={MonitorCog} label="API answers in" value={unit(operational.p95, " ms")} detail={`95% of requests, ${percent(operational.errorRate)} errors`} tone="warning" />
      </section>
      <p className="muted">A dash means there is not enough to go by yet.</p>
      <section className="content-grid">
        <div className="panel chart-panel">
          <PanelHeader title="Last two weeks" subtitle="New members, calls and sales in dollars" icon={BarChart3} />
          <ChartBox>
            <LineChart data={trends}>
              <CartesianGrid stroke="rgba(160,160,184,0.12)" vertical={false} />
              <XAxis dataKey="label" tick={{ fill: "#A0A0B8", fontSize: 11 }} tickLine={false} axisLine={false} />
              <YAxis tick={{ fill: "#A0A0B8", fontSize: 11 }} tickLine={false} axisLine={false} />
              <Tooltip contentStyle={tooltipStyle} />
              <Legend iconType="circle" iconSize={8} />
              <Line type="monotone" name="New members" dataKey="users" stroke="#EC4899" strokeWidth={3} dot={false} />
              <Line type="monotone" name="Sales ($)" dataKey="revenue" stroke="#F59E0B" strokeWidth={3} dot={false} />
              <Line type="monotone" name="Calls" dataKey="sessions" stroke="#00D4AA" strokeWidth={3} dot={false} />
            </LineChart>
          </ChartBox>
        </div>
        <div className="panel">
          <PanelHeader title="API server" subtitle={`The one that answered, since ${formatDate(operational.since)}`} icon={MonitorCog} />
          <InfoList rows={[
            ["Requests", formatNumber(operational.requests)],
            ["Half answered within", unit(operational.p50, " ms")],
            ["95% within", unit(operational.p95, " ms")],
            ["99% within", unit(operational.p99, " ms")],
          ]} />
        </div>
        {bestHour && <BestHourPanel best={bestHour} />}
        <RankingPanel title="Discovery ranking" ranking={ranking.discovery} good="Swipes that lead to a real chat" returns />
        <RankingPanel title="Call matching" ranking={ranking.calls} good="Calls that go well" />
        {ranking.discovery.conversation && ranking.calls.conversation && (
          <TrialPanel
            title="Conversation history"
            subtitle="How often recent conversation patterns help people connect again with someone new"
            trials={[
              ["Discovery", "Swipes that lead to a real chat", ranking.discovery.conversation],
              ["Calls", "Calls that go well", ranking.calls.conversation],
            ]}
          />
        )}
        {ranking.discovery.reciprocal && ranking.calls.reciprocal && (
          <TrialPanel
            title="Reciprocal fit"
            subtitle="Do conversations go better when the other person's recent likes also suggest a fit?"
            trials={[
              ["Discovery", "Swipes that lead to a real chat", ranking.discovery.reciprocal],
              ["Calls", "Calls that go well", ranking.calls.reciprocal],
            ]}
          />
        )}
        {ranking.discovery.segments && (
          <SegmentPanel title="Discovery by group" subtitle="Members with contact on two occasions within a week" ranking={ranking.discovery} />
        )}
        {ranking.calls.segments && (
          <SegmentPanel title="Calls by group" subtitle="Members whose latest search of the past day led to a good call" ranking={ranking.calls} />
        )}
        {ranking.discovery.personal && ranking.calls.personal && (
          <TrialPanel
            title="Personal weights"
            subtitle="For members whose own choices predict what they like better than everyone's do"
            trials={[
              ["Discovery", "Swipes that lead to a real chat", ranking.discovery.personal],
              ["Calls", "Calls that go well", ranking.calls.personal],
            ]}
          />
        )}
        {ranking.discovery.rhythm && (
          <TrialPanel
            title="Reply rhythm"
            subtitle="Do chats go better between people who answer at a similar pace?"
            trials={[["Discovery", "Swipes that lead to a real chat", ranking.discovery.rhythm]]}
          />
        )}
        {ranking.discovery.fatigue && (
          <TrialPanel
            title="Fewer look-alikes"
            subtitle="Profiles very similar to several that were passed on come later"
            trials={[["Discovery", "Swipes that lead to a real chat", ranking.discovery.fatigue]]}
          />
        )}
        {ranking.relatedInterests && (
          <TrialPanel
            title="Related interests"
            subtitle="Starts from the groups in the app, then learns what people choose together"
            before={[["Learned from profiles", formatNumber(ranking.relatedInterests.profiles)]]}
            trials={[
              ["Discovery", "Swipes that lead to a real chat", ranking.discovery.related],
              ["Calls", "Calls that go well", ranking.calls.related],
            ]}
            after={[["Closest", ranking.relatedInterests.strongest.map((pair) => pair.join(" + ")).join(", ") || "–"]]}
          />
        )}
        {ranking.discovery.bestPhoto && (
          <TrialPanel
            title="Best photo first"
            subtitle="Learns which photo of someone gets the most likes. Without it, their oldest comes first"
            before={[["Swipes that are likes: with / without", `${percent(ranking.discovery.bestPhoto.used.likeRate ?? null)} / ${percent(ranking.discovery.bestPhoto.control.likeRate ?? null)}`]]}
            trials={[["Discovery", "Swipes that lead to a real chat", ranking.discovery.bestPhoto]]}
          />
        )}
        {ranking.yourTurn && (
          <TrialPanel
            title="Your turn"
            subtitle="Brings back chats in which the other person waits for an answer"
            before={[["Chats brought back", formatNumber(ranking.yourTurn.chats)]]}
            trials={[["Chats", "Answered within three days", ranking.yourTurn]]}
            after={[
              ["Went on after that: with / without", `${percent(ranking.yourTurn.wentOnRate.used)} / ${percent(ranking.yourTurn.wentOnRate.control)}`],
              ["Order", ranking.yourTurn.learned ? "Learned from members" : "Standard"],
            ]}
          />
        )}
        {ranking.dailyPicks && (
          <div className="panel">
            <PanelHeader
              title="Pick of the day"
              subtitle="Two verified members who may like each other, each first in the other's deck"
              icon={Heart}
            />
            <InfoList rows={[
              ["Status", ranking.dailyPicks.status === "stopped" ? "Off: members did worse with it" : "On"],
              ["Picks seen", formatNumber(ranking.dailyPicks.seen)],
              ["Matched with each other: shown / not shown", `${percent(ranking.dailyPicks.used.goodRate)} / ${percent(ranking.dailyPicks.control.goodRate)}`],
              ["Both wrote", percent(ranking.dailyPicks.chatRate)],
              ["Back the next day: shown / not shown", `${percent(ranking.dailyPicks.used.returnRate)} / ${percent(ranking.dailyPicks.control.returnRate)}`],
              ["Likes that end in a block or report: picks / others", `${percent(ranking.dailyPicks.used.badRate)} / ${percent(ranking.dailyPicks.control.badRate)}`],
            ]} />
          </div>
        )}
        {ranking.reminders && (
          <TrialPanel
            title="Reminder times"
            subtitle="Sends the first Power Hour reminder when each member usually opens Delta"
            before={[["Members with a habit, reminded", formatNumber(ranking.reminders.members)]]}
            trials={[["Reminders", "Came to Power Hour", ranking.reminders]]}
          />
        )}
        {ranking.comebacks && (
          <TrialPanel
            title="Comebacks"
            subtitle="One notification for members who stay away longer than they usually do, if something waits for them"
            before={[["Members invited back", formatNumber(ranking.comebacks.members)]]}
            trials={[["Invitations", "Back within three days", ranking.comebacks]]}
            after={[["Switched notifications off: with / without", `${percent(ranking.comebacks.offRate.used)} / ${percent(ranking.comebacks.offRate.control)}`]]}
          />
        )}
        {ranking.chatStarters && (
          <TrialPanel
            title="Chat starters"
            subtitle="Learns which suggested first messages get an answer"
            before={[["Suggestions offered in chats", formatNumber(ranking.chatStarters.offers)]]}
            trials={[["Chats", "Chats in which both wrote", ranking.chatStarters]]}
            after={[["Answered most", ranking.chatStarters.best.map(({ id, rate }) => `${id.replaceAll("-", " ")} (${percent(rate)})`).join(", ") || "–"]]}
          />
        )}
        {ranking.taste && (
          <TrialPanel
            title="Taste groups"
            subtitle="Suggests people whom members with the same taste liked"
            before={[
              ["Learned from likes", formatNumber(ranking.taste.likes)],
              ["Picks the one who was liked (a coin toss is 50%)", percent(ranking.taste.accuracy)],
            ]}
            trials={[["Discovery", "Swipes that lead to a real chat", ranking.discovery.taste]]}
          />
        )}
      </section>
      <section className="three-column-grid">
        <BreakdownPanel title="Members by country" icon={MapPin} items={growth.regions} />
        <BreakdownPanel title="Reports by kind" icon={Flag} items={safety.categoryBreakdown} />
        <BreakdownPanel title="Requests that failed" icon={AlertTriangle} items={operational.endpointErrors} />
      </section>
    </div>
  );
}

function AuditView({
  logs,
  query,
  action,
  onQueryChange,
  onActionChange,
  onExport,
}: {
  logs: AuditLog[];
  query: string;
  action: string;
  onQueryChange: (query: string) => void;
  onActionChange: (action: string) => void;
  onExport: () => void;
}) {
  return (
    <div className="view-stack">
      <FilterBar>
        <SearchField value={query} onChange={onQueryChange} placeholder="Search actor, target, action, or reason" />
        <Select label="Area" value={action} onChange={onActionChange} options={["all", "admin", "moderation", "media", "wallet"]} />
        <button className="secondary-action" type="button" onClick={onExport}><Database size={18} />Export</button>
      </FilterBar>
      <section>
        <div className="panel table-panel">
          <PanelHeader title="Audit logs" subtitle="Who did what, to whom, and why" icon={FileText} />
          <DataTable
            headers={["Created", "Actor", "Target", "Action", "Reason"]}
            rows={logs.map((log) => [
              <span key="created">{formatDate(log.createdAt)}</span>,
              <strong key="actor">{log.actor}</strong>,
              <span key="target">{log.target}</span>,
              <span key="action">{humanize(log.action)}</span>,
              <span key="reason" className="muted wrap-cell">{log.reason}</span>,
            ])}
          />
        </div>
      </section>
    </div>
  );
}

function AdminsView({ accounts, role, onAction, onCreate }: { accounts: AdminAccount[]; role: AdminRole; onAction: (id: string, action: string) => void; onCreate: () => void }) {
  return (
    <div className="view-stack">
      <FilterBar>
        <button className="primary-inline" type="button" disabled={role !== "super_admin"} onClick={onCreate}><UserCog size={18} />Create admin</button>
      </FilterBar>
      <div className="panel table-panel">
        <PanelHeader title="Admin management" subtitle="Roles and access" icon={UserCog} />
        <DataTable
          headers={["Admin", "Role", "Status", "Last change", "Actions"]}
          rows={accounts.map((account) => [
            <UserAccount key="admin" account={account} />,
            <span key="role">{roleLabels[account.role]}</span>,
            <Badge key="status" label={account.status} tone={account.status === "active" ? "success" : account.status === "revoked" ? "danger" : "warning"} />,
            <span key="active">{formatDate(account.lastActiveAt)}</span>,
            <div className="table-actions" key="actions">
              <button className="table-action" type="button" disabled={role !== "super_admin"} onClick={() => onAction(account.id, "assign_role")}>Role</button>
              {account.status === "active"
                ? <button className="table-action danger" type="button" disabled={role !== "super_admin"} onClick={() => onAction(account.id, "revoke")}>Revoke</button>
                : <button className="table-action" type="button" disabled={role !== "super_admin"} onClick={() => onAction(account.id, "restore")}>Restore</button>}
            </div>,
          ])}
        />
      </div>
    </div>
  );
}

function SettingsView({ settings }: { settings: SystemSettings }) {
  const { likes, delts, calls, perks } = settings;
  return (
    <div className="view-stack">
      <p className="muted">These rules are part of the API, so changing one takes a new version of it. Power Hour is set with POWER_HOUR and POWER_HOUR_TIMEZONE.</p>
      <section className="three-column-grid">
        <div className="panel">
          <PanelHeader title="Likes a day" subtitle="Super likes count too" icon={Heart} />
          <InfoList rows={[["Monday to Friday", String(likes.weekday)], ["Saturday and Sunday", String(likes.weekend)]]} />
        </div>
        <div className="panel">
          <PanelHeader title="Free delts" subtitle="And what a call costs" icon={Coins} />
          <InfoList rows={[
            ["On joining", String(delts.welcome)],
            ["Every week", `${delts.weekly}, up to ${delts.weeklyUpTo}`],
          ]} />
        </div>
        <div className="panel">
          <PanelHeader title="Packages" subtitle="List prices in the stores" icon={CircleDollarSign} />
          <InfoList rows={settings.packages.map((item) => [`${item.name} (${item.delts} delts)`, currency(item.priceUsd)])} />
        </div>
      </section>
      <section className="content-grid">
        <div className="panel">
          <PanelHeader title="Live calls" subtitle="Calls a day with someone new, and what is free" icon={Coins} />
          <InfoList rows={[
            ["Power Hour, every call free", calls?.powerHour ?? "Off"],
            ["Free calls, first day", String(calls?.freeFirstDay ?? "–")],
            ["Free calls, after that", String(calls?.freeDaily ?? "–")],
            ["Another call", `${calls?.extra ?? "–"} delts`],
          ]} />
        </div>
        <div className="panel">
          <PanelHeader title="Extras" subtitle="Price in delts" icon={Coins} />
          <InfoList rows={Object.entries(perks ?? {}).map(([name, price]) => [humanize(name), String(price)])} />
        </div>
      </section>
      <section className="content-grid">
        <div className="panel table-panel narrow-table">
          <PanelHeader title="Rate limits" subtitle="Requests one person (or address) can make" icon={Gauge} />
          <DataTable
            headers={["For", "Requests", "In"]}
            rows={settings.rateLimits.map((limit) => [
              <strong key="key">{humanize(limit.key.toLowerCase())}</strong>,
              <span key="max">{formatNumber(limit.max)}</span>,
              <span key="window">{limit.windowSeconds / 60} minutes</span>,
            ])}
          />
        </div>
        <div className="panel">
          <PanelHeader title="Trust score" subtitle="What a low score takes away" icon={ShieldCheck} />
          <InfoList rows={settings.trust.map((rule) => [rule.label, `below ${rule.below}`])} />
        </div>
      </section>
    </div>
  );
}

function AppealsView({ appeals, role, onDecide }: { appeals: Appeal[]; role: AdminRole; onDecide: (id: string, decision: "approved" | "rejected") => void }) {
  const canDecide = ["super_admin", "admin", "trust_safety_manager"].includes(role);
  return (
    <div className="panel table-panel">
      <PanelHeader title="Appeals" subtitle="People who ask us to open their account again, longest waiting first" icon={Scale} />
      {appeals.length === 0 && <p className="muted">Nobody has appealed yet.</p>}
      {appeals.length > 0 && <DataTable
        headers={["Member", "Account", "What they say", "Sent", "Decision"]}
        rows={appeals.map((appeal) => [
          <strong key="user">{appeal.userName}</strong>,
          <Badge key="account" label={appeal.accountStatus} tone="danger" />,
          <p key="message" className="wrap-cell">{appeal.message}</p>,
          <span key="sent">{formatDate(appeal.createdAt)}</span>,
          appeal.status === "open" ? (
            <div className="table-actions" key="actions">
              <button className="table-action" type="button" disabled={!canDecide} onClick={() => onDecide(appeal.id, "approved")}>Open account</button>
              <button className="table-action danger" type="button" disabled={!canDecide} onClick={() => onDecide(appeal.id, "rejected")}>Keep closed</button>
            </div>
          ) : (
            <p key="answer" className="wrap-cell"><Badge label={appeal.status} tone={appeal.status === "approved" ? "success" : "neutral"} /> {appeal.answer} ({appeal.decidedBy})</p>
          ),
        ])}
      />}
    </div>
  );
}

function Metric({ icon: Icon, label, value, detail, tone }: { icon: ElementType; label: string; value: string; detail: string; tone: Tone }) {
  return (
    <article className={`metric-card tone-${tone}`}>
      <div className="metric-icon"><Icon size={20} /></div>
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </article>
  );
}

function PanelHeader({ title, subtitle, icon: Icon }: { title: string; subtitle: string; icon: ElementType }) {
  return (
    <div className="panel-header">
      <div>
        <h2>{title}</h2>
        <p>{subtitle}</p>
      </div>
      <Icon size={20} />
    </div>
  );
}

function EmptyDetail({ title, body, icon }: { title: string; body: string; icon: ElementType }) {
  return (
    <div className="panel detail-panel empty-panel">
      <PanelHeader title={title} subtitle="" icon={icon} />
      <p>{body}</p>
    </div>
  );
}

function FilterBar({ children }: { children: ReactNode }) {
  return <div className="filter-bar">{children}</div>;
}

function SearchField({ value, onChange, placeholder }: { value: string; onChange: (value: string) => void; placeholder: string }) {
  return (
    <label className="search-box">
      <Search size={18} />
      <input type="search" value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} aria-label={placeholder} />
    </label>
  );
}

function Select({ value, onChange, options, label }: { value: string; onChange: (value: string) => void; options: Array<string | [value: string, label: string]>; label?: string }) {
  return (
    <label className="select-box">
      {label && <span>{label}</span>}
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map((option) => {
          const [key, text] = typeof option === "string" ? [option, capitalize(humanize(option))] : option;
          return <option key={key} value={key}>{text}</option>;
        })}
      </select>
    </label>
  );
}

function DataTable({ headers, rows }: { headers: string[]; rows: ReactNode[][] }) {
  return (
    <div className="data-table-wrap">
      <table className="data-table">
        <thead>
          <tr>{headers.map((header) => <th key={header}>{header}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>{row.map((cell, cellIndex) => <td key={cellIndex}>{cell}</td>)}</tr>
          ))}
          {rows.length === 0 && <tr><td className="muted" colSpan={headers.length}>Nothing here.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

function ChartBox({ children }: { children: ReactElement }) {
  return <div className="chart-box"><ResponsiveContainer width="100%" height="100%">{children}</ResponsiveContainer></div>;
}

function BreakdownPanel({ title, icon, items }: { title: string; icon: ElementType; items: Array<{ label: string; value: number; detail?: string }> }) {
  const total = Math.max(1, items.reduce((sum, item) => sum + item.value, 0));
  return (
    <div className="panel">
      <PanelHeader title={title} subtitle={items.length ? "Biggest share has the longest bar" : "Nothing to show yet"} icon={icon} />
      <div className="stack-list">
        {items.map((item) => (
          <div className="bar-row" key={item.label}>
            <div><strong>{item.label}</strong><small>{item.detail || formatNumber(item.value)}</small></div>
            <span><i style={{ width: `${Math.max(8, (item.value / total) * 100)}%` }} /></span>
          </div>
        ))}
      </div>
    </div>
  );
}

function StatusRow({ label, value, tone }: { label: string; value: string; tone: Tone }) {
  return (
    <div className="status-row">
      <div>
        <strong>{label}</strong>
        <small>{value}</small>
      </div>
      <Badge label={tone} tone={tone} />
    </div>
  );
}

function UserCell({ user }: { user: AdminUser }) {
  return (
    <div className="user-cell">
      <div className="avatar">{initials(user.name)}</div>
      <div>
        <strong>{user.name}</strong>
        <small>{user.email}</small>
      </div>
    </div>
  );
}

function UserAccount({ account }: { account: AdminAccount }) {
  return (
    <div className="user-cell">
      <div className="avatar">{initials(account.name)}</div>
      <div>
        <strong>{account.name}</strong>
        <small>{account.email}</small>
      </div>
    </div>
  );
}

function Badge({ label, tone }: { label: string; tone: Tone | string }) {
  return <span className={`badge tone-${tone}`}>{label}</span>;
}

function SectionTitle({ title }: { title: string }) {
  return <h3 className="section-title">{title}</h3>;
}

function InfoTile({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="info-tile">
      <span>{label}</span>
      <strong>{value}</strong>
      {detail && <small>{detail}</small>}
    </div>
  );
}

function BooleanTile({ label, enabled }: { label: string; enabled: boolean }) {
  return <InfoTile label={label} value={enabled ? "Allowed" : "Restricted"} />;
}

const clock = (hour: number) => `${hour % 12 || 12} ${hour < 12 ? "AM" : "PM"}`;

function BestHourPanel({ best }: { best: NonNullable<AdminDataset["analytics"]["bestHour"]> }) {
  const { current, busiest, hours, members, timeZone, advice } = best;
  const text = advice === "waiting" || busiest === null
    ? "Needs 100 members and two weeks to go by"
    : advice === "good"
      ? "Power Hour is at a good time"
      : `${clock(busiest)} would reach more members${current === null ? "" : ` than ${clock(current)}`}`;
  const at = (hour: number | null) => (hour === null ? undefined : hours[hour]);
  return (
    <div className="panel">
      <PanelHeader title="Best time for Power Hour" subtitle={text} icon={Clock3} />
      <ChartBox>
        <BarChart data={hours.map(({ hour, share }) => ({ label: clock(hour), share: Math.round(share * 1000) / 10 }))}>
          <CartesianGrid stroke="rgba(160,160,184,0.12)" vertical={false} />
          <XAxis dataKey="label" tick={{ fill: "#A0A0B8", fontSize: 11 }} tickLine={false} axisLine={false} />
          <YAxis unit="%" tick={{ fill: "#A0A0B8", fontSize: 11 }} tickLine={false} axisLine={false} />
          <Tooltip contentStyle={tooltipStyle} />
          <Bar name="Members there (%)" dataKey="share" fill="#00D4AA" radius={[6, 6, 0, 0]} />
        </BarChart>
      </ChartBox>
      <InfoList rows={[
        ["Learned from", `${formatNumber(members)} members, 28 days`],
        ["Members there: current hour without the offer / busiest", `${percent(at(current)?.share ?? null)} / ${percent(at(busiest)?.share ?? null)}`],
        ["Paid calls in the busiest hour, 28 days", at(busiest) ? formatNumber(at(busiest)!.paidCalls) : "–"],
        ["Clock", timeZone],
      ]} />
    </div>
  );
}

function RankingPanel({ title, ranking, good, returns = false }: { title: string; ranking: Ranking; good: string; returns?: boolean }) {
  const { learned, control, policy } = ranking;
  const outcomes: [string, string][] = [];
  if (policy) {
    for (const group of ["current", "baseline"] as const) {
      const row = policy[group];
      if (!row.total) continue;
      const sample = formatNumber(row.total);
      const label = group === "baseline" ? "Baseline" : "Current";
      outcomes.push([
        returns ? `${label} · contact on two occasions within a week (${sample} viewers)`
          : `${label} · successful calls per hello (${sample} hellos, past day)`,
        percent(row.good / row.total),
      ]);
      if (!returns) {
        outcomes.push(
          [`${label} · no answer / missed`, `${percent(row.abandoned / row.total)} / ${percent(row.unanswered / row.total)}`],
          [`${label} · 90th percentile wait`, row.waitP90 == null ? "–" : `${row.waitP90}s`],
        );
      }
    }
  }
  const subtitle = {
    learned: "Uses what it learned from members",
    standard: "Standard, until the learned one predicts better",
    stopped: "Back to standard: members did worse with the learned one",
  }[ranking.status];
  const versus = (a: number | null, b: number | null) => `${percent(a)} / ${percent(b)}`;
  return (
    <div className="panel">
      <PanelHeader title={title} subtitle={subtitle} icon={Heart} />
      <InfoList rows={[
        ...outcomes,
        ["Learned from", formatNumber(ranking.examples)],
        ["Weighted accuracy, learned / standard", versus(ranking.learnedAccuracy, ranking.standardAccuracy)],
        ...(ranking.topThree ? [[
          `Top three in replay, learned / standard (${formatNumber(ranking.topThree.members)} members)`,
          versus(ranking.topThree.learned, ranking.topThree.standard),
        ] as [string, string]] : []),
        ...(ranking.frontViews?.viewed ? [[
          "First three cards viewed that led to a chat or long call",
          `${percent(ranking.frontViews.good / ranking.frontViews.viewed)} (${formatNumber(ranking.frontViews.viewed)} views)`,
        ] as [string, string]] : []),
        [`${good}: learned / control`, versus(learned.goodRate, control.goodRate)],
        ["Blocked or reported: learned / control", versus(learned.badRate, control.badRate)],
        ...(returns ? [["Back within a week: learned / control", versus(learned.returnRate, control.returnRate)] as [string, string]] : []),
        ["Last trained", ranking.trainedAt ? formatDate(ranking.trainedAt) : "–"],
      ]} />
    </div>
  );
}

/** The current and the baseline policy, for groups that an average can hide. */
function SegmentPanel({ title, subtitle, ranking }: { title: string; subtitle: string; ranking: Ranking }) {
  const names = { new: "First two weeks", established: "Longer members", smallPool: "Few people to choose from", largePool: "Many people to choose from" };
  const verdicts = { better: "better than baseline", worse: "worse than baseline", unclear: "no clear difference yet" };
  return (
    <div className="panel">
      <PanelHeader title={title} subtitle={subtitle} icon={Users} />
      <InfoList rows={(ranking.segments ?? []).flatMap((row): Array<[string, string]> => [
        [`${names[row.name]}: current / baseline`, `${percent(row.current)} / ${percent(row.baseline)}`],
        [`${formatNumber(row.members.current)} / ${formatNumber(row.members.baseline)} members`, verdicts[row.verdict]],
      ])} />
    </div>
  );
}

/** A signal that has to show that it helps, for those with it and those without. */
function TrialPanel({ title, subtitle, trials, before = [], after = [] }: {
  title: string; subtitle: string; before?: Array<[string, string]>; after?: Array<[string, string]>;
  trials: Array<[name: string, good: string, trial: Ranking["related"]]>;
}) {
  const versus = (a: number | null, b: number | null) => `${percent(a)} / ${percent(b)}`;
  const rows = trials.flatMap(([name, good, trial]): Array<[string, string]> => {
    if (!trial) return [];
    const { status, used, control } = trial;
    return [
      [name, { waiting: "Off until it predicts better than chance", on: "On", stopped: "Off: members did worse with it" }[status]],
      ...(used.total !== undefined && control.total !== undefined ? [
        [`${name} sample, with / without`, `${formatNumber(used.total)} / ${formatNumber(control.total)}`] as [string, string],
      ] : []),
      [`${good}: with / without`, versus(used.goodRate, control.goodRate)],
      ...(name === "Reminders" ? [] : [
        [`${name}, blocked or reported: with / without`, versus(used.badRate, control.badRate)] as [string, string],
      ]),
    ];
  });
  return (
    <div className="panel">
      <PanelHeader title={title} subtitle={subtitle} icon={Heart} />
      <InfoList rows={[...before, ...rows, ...after]} />
    </div>
  );
}

function InfoList({ rows }: { rows: Array<[string, string]> }) {
  return (
    <div className="info-list">
      {rows.map(([label, value]) => (
        <div key={label}><span>{label}</span><strong>{value}</strong></div>
      ))}
    </div>
  );
}

function TimelineItem({ label, detail }: { label: string; detail: string }) {
  return (
    <div className="timeline-item">
      <i />
      <div>
        <strong>{label}</strong>
        <small>{detail}</small>
      </div>
    </div>
  );
}

function TrustMeter({ value, large = false }: { value: number; large?: boolean }) {
  return (
    <div className={large ? "trust-meter large" : "trust-meter"}>
      <span><i style={{ width: `${clamp(value, 0, 100)}%` }} /></span>
      <strong>{value}</strong>
    </div>
  );
}

function ActionButton({ icon: Icon, label, onClick, tone = "neutral", disabled = false }: { icon: ElementType; label: string; onClick: () => void; tone?: Tone; disabled?: boolean }) {
  return (
    <button className={`action-button tone-${tone}`} type="button" onClick={onClick} disabled={disabled}>
      <Icon size={16} />
      {label}
    </button>
  );
}

function Pagination({ page, totalPages, onPageChange }: { page: number; totalPages: number; onPageChange: (page: number) => void }) {
  return (
    <div className="pagination">
      <button className="icon-button" type="button" disabled={page <= 1} onClick={() => onPageChange(Math.max(1, page - 1))} aria-label="Previous page"><ChevronLeft size={18} /></button>
      <span>Page {page} of {totalPages}</span>
      <button className="icon-button" type="button" disabled={page >= totalPages} onClick={() => onPageChange(Math.min(totalPages, page + 1))} aria-label="Next page"><ChevronRight size={18} /></button>
    </div>
  );
}

const tooltipStyle = {
  background: "#13131A",
  border: "1px solid #28283A",
  color: "#F8F8FC",
  borderRadius: 12,
};

function titleFor(view: ViewKey) {
  return {
    overview: "Overview",
    users: "User management",
    reports: "Report queue",
    cases: "Moderation cases",
    appeals: "Appeals",
    sessions: "Live sessions",
    media: "Media review",
    trust: "Trust & safety",
    wallet: "Wallet and revenue",
    analytics: "Analytics",
    audit: "Audit logs",
    admins: "Admin management",
    blog: "Blog",
    settings: "Settings",
  }[view];
}

function canAccess(roles: AdminRole[] | "all", role: AdminRole) {
  return roles === "all" || roles.includes(role);
}

function canModerate(role: AdminRole) {
  return ["super_admin", "admin", "trust_safety_manager", "moderator"].includes(role);
}

function canTakeUserAction(role: AdminRole) {
  return ["super_admin", "admin", "trust_safety_manager", "moderator", "support"].includes(role);
}

function canUseWallet(role: AdminRole) {
  return ["super_admin", "admin", "finance"].includes(role);
}

function readSessionExpiry() {
  const raw = window.localStorage.getItem("delta_admin_session_expires_at");
  const stored = Number(raw || "0");
  if (raw) return stored;

  const nextExpiry = Date.now() + sessionDurationMs;
  window.localStorage.setItem("delta_admin_session_expires_at", String(nextExpiry));
  return nextExpiry;
}

function historyDetail(entry: HistoryEntry) {
  const by = `${entry.actor} - ${formatDate(entry.createdAt)}`;
  return entry.reason ? `${entry.reason} (${by})` : by;
}

function filterUsers(users: AdminUser[], filters: Record<string, string>) {
  const needle = filters.query.trim().toLowerCase();
  return [...users]
    .filter((user) => {
      const search = `${user.id} ${user.email} ${user.phone} ${user.name}`.toLowerCase();
      const queryMatch = !needle || search.includes(needle);
      const statusMatch = filters.status === "all" || user.status === filters.status;
      const verificationMatch = filters.verification === "all" || user.verificationStatus === filters.verification;
      const regionMatch = filters.region === "all" || user.region === filters.region;
      const trustMatch = user.trustScore >= Number(filters.minTrust || "0");
      return queryMatch && statusMatch && verificationMatch && regionMatch && trustMatch;
    })
    .sort((a, b) => {
      if (filters.sort === "trustScore") return b.trustScore - a.trustScore;
      return String(b[filters.sort as keyof AdminUser] || "").localeCompare(String(a[filters.sort as keyof AdminUser] || ""));
    });
}

function filterReports(reports: AdminReport[], filters: Record<string, string>) {
  const severityRank: Record<string, number> = { critical: 4, high: 3, medium: 2, low: 1 };
  return [...reports]
    .filter((report) => {
      const statusMatch = filters.status === "all" || report.status === filters.status;
      const severityMatch = filters.severity === "all" || report.severity === filters.severity;
      const categoryMatch = filters.category === "all" || report.category === filters.category;
      return statusMatch && severityMatch && categoryMatch;
    })
    .sort((a, b) => {
      if (filters.sort === "priority") return b.priority - a.priority;
      if (filters.sort === "severity") return severityRank[b.severity] - severityRank[a.severity];
      return String(b[filters.sort as keyof AdminReport] || "").localeCompare(String(a[filters.sort as keyof AdminReport] || ""));
    });
}

function filterSessions(sessions: LiveSession[], filters: { query: string; status: string; region: string; interest: string; reportedOnly: boolean }) {
  const needle = filters.query.trim().toLowerCase();
  return sessions.filter((session) => {
    const search = `${session.sessionId} ${session.roomName} ${session.participants.join(" ")}`.toLowerCase();
    const queryMatch = !needle || search.includes(needle);
    const statusMatch = filters.status === "all" || session.status === filters.status;
    const regionMatch = filters.region === "all" || session.region === filters.region;
    const interestMatch = filters.interest === "all" || session.interest === filters.interest;
    const reportedMatch = !filters.reportedOnly || session.reported;
    return queryMatch && statusMatch && regionMatch && interestMatch && reportedMatch;
  });
}

function severityTone(severity: string): Tone {
  if (severity === "critical" || severity === "high") return "danger";
  if (severity === "medium") return "warning";
  return "neutral";
}

function riskTone(risk: string): Tone {
  if (["critical", "high", "restricted"].includes(risk)) return "danger";
  if (["medium", "new"].includes(risk)) return "warning";
  if (["verified", "trusted", "low"].includes(risk)) return "success";
  return "neutral";
}

function toggleValue(values: string[], value: string) {
  return values.includes(value) ? values.filter((item) => item !== value) : [...values, value];
}

function unique(values: string[]) {
  return Array.from(new Set(values.filter(Boolean)));
}

function capitalize(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function humanize(value: string) {
  return value.replace(/_/g, " ");
}

function formatNumber(value: number) {
  return new Intl.NumberFormat("en-US").format(value);
}

function unit(value: number | null, suffix: string) {
  return value === null ? "–" : `${formatNumber(value)}${suffix}`;
}

function currency(value: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: value % 1 ? 2 : 0 }).format(value);
}

function percent(value: number | null) {
  return value === null ? "–" : `${Math.round(value * 100)}%`;
}

function formatDate(value: string) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return "n/a";
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(date);
}

function formatDuration(seconds: number) {
  if (!seconds) return "0:00";
  const minutes = Math.floor(seconds / 60);
  const remaining = seconds % 60;
  return `${minutes}:${remaining.toString().padStart(2, "0")}`;
}

function formatSessionTime(milliseconds: number) {
  if (!milliseconds) return "expired";
  const totalMinutes = Math.max(1, Math.ceil(milliseconds / 60000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (!hours) return `${minutes}m left`;
  return `${hours}h ${minutes.toString().padStart(2, "0")}m left`;
}

function initials(value: string) {
  return value.split(" ").map((part) => part[0]).join("").slice(0, 2).toUpperCase();
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function csvCell(value: string) {
  return `"${value.replace(/"/g, '""')}"`;
}
