import { useState } from "react";
import { AccountProvider, useAccount } from "./account/AccountProvider";
import { AuthProvider } from "./auth/AuthProvider";
import AccountBadge from "./components/AccountBadge";
import AccountChooser from "./components/AccountChooser";
import FriendsPage from "./components/FriendsPage";
import LearnScreen from "./components/LearnScreen";
import LeaderboardPage from "./components/LeaderboardPage";
import SettingsScreen, { ModeSelectModal } from "./components/SettingsScreen";
import SyncConflictModal from "./components/SyncConflictModal";
import Training from "./training/Training";
import VerbTable from "./components/VerbTable";
import { loadProgress, saveProgress } from "./storage/persistence";
import type { PracticeMode } from "./storage/progress";
import { SyncProvider } from "./sync/SyncProvider";
import { useTheme } from "./theme/useTheme";

type Tab = "home" | "learn" | "table" | "leaderboard" | "friends" | "settings";

/** 应用根：登录状态 → 账户模式 → 云同步（本地模式不触发同步） */
export default function App() {
  return (
    <AuthProvider>
      <AccountProvider>
        <SyncProvider>
          <AppGate />
        </SyncProvider>
      </AccountProvider>
    </AuthProvider>
  );
}

/** 首次进入门禁：加载中 / 账户选择页 / 主界面 */
function AppGate() {
  const { entry } = useAccount();
  if (entry === "loading") {
    return (
      <main className="app-shell">
        <p style={{ fontSize: 14, color: "var(--text-secondary)" }}>正在检查账户状态…</p>
      </main>
    );
  }
  if (entry === "chooser") return <AccountChooser />;
  return <AppShell />;
}

function AppShell() {
  const [tab, setTab] = useState<Tab>("home");
  // undefined = 用户尚未选择练习模式 → 首次打开弹窗询问
  const [mode, setMode] = useState<PracticeMode | undefined>(
    () => loadProgress().practiceMode,
  );
  const theme = useTheme();

  const chooseMode = (m: PracticeMode) => {
    saveProgress({ ...loadProgress(), practiceMode: m });
    setMode(m);
  };

  return (
    <main className="app-shell">
      <h1 style={{ marginBottom: 4 }}>变にまび</h1>
      <p className="subtitle">天天变，烦不烦？</p>

      <div style={{ marginBottom: 16 }}>
        <AccountBadge onOpenSettings={() => setTab("settings")} />
      </div>

      <nav className="tabs" aria-label="主导航">
        <TabButton active={tab === "home"} onClick={() => setTab("home")}>
          主页
        </TabButton>
        <TabButton active={tab === "learn"} onClick={() => setTab("learn")}>
          学习
        </TabButton>
        <TabButton active={tab === "table"} onClick={() => setTab("table")}>
          查词
        </TabButton>
        <TabButton active={tab === "leaderboard"} onClick={() => setTab("leaderboard")}>
          排行
        </TabButton>
        <TabButton active={tab === "friends"} onClick={() => setTab("friends")}>
          好友
        </TabButton>
        <TabButton active={tab === "settings"} onClick={() => setTab("settings")}>
          设置
        </TabButton>
      </nav>

      <div key={tab} className="fade-slide-in">
        {tab === "home" && <Training />}
        {tab === "learn" && <LearnScreen />}
        {tab === "table" && <VerbTable />}
        {tab === "leaderboard" && <LeaderboardPage />}
        {tab === "friends" && <FriendsPage />}
        {tab === "settings" && (
          <SettingsScreen themeMode={theme.mode} onThemeChange={theme.changeTheme} />
        )}
      </div>

      {mode === undefined && <ModeSelectModal onChoose={chooseMode} />}
      <SyncConflictModal />
    </main>
  );
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: string;
}) {
  return (
    <button
      onClick={onClick}
      className={active ? "tab-button tab-button-active" : "tab-button"}
      aria-pressed={active}
    >
      {children}
    </button>
  );
}
