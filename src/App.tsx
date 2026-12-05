import { memo, useState } from "react";
import type { ReactNode } from "react";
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

// 各标签页保持挂载后，缓存组件实例：切换标签时未变化的页面不再重复渲染
const MemoTraining = memo(Training);
const MemoLearnScreen = memo(LearnScreen);
const MemoVerbTable = memo(VerbTable);
const MemoLeaderboardPage = memo(LeaderboardPage);
const MemoFriendsPage = memo(FriendsPage);
const MemoSettingsScreen = memo(SettingsScreen);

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
  // 已访问过的标签页保持挂载（keep-alive），避免切换时卸载重渲染造成卡顿
  const [visited, setVisited] = useState<ReadonlySet<Tab>>(() => new Set<Tab>(["home"]));
  // undefined = 用户尚未选择练习模式 → 首次打开弹窗询问
  const [mode, setMode] = useState<PracticeMode | undefined>(
    () => loadProgress().practiceMode,
  );
  const theme = useTheme();

  const switchTab = (next: Tab) => {
    setVisited((prev) => (prev.has(next) ? prev : new Set(prev).add(next)));
    setTab(next);
  };

  const chooseMode = (m: PracticeMode) => {
    saveProgress({ ...loadProgress(), practiceMode: m });
    setMode(m);
  };

  return (
    <main className="app-shell">
      <h1 style={{ marginBottom: 4 }}>变にまび</h1>
      <p className="subtitle">天天变，烦不烦？</p>

      <div style={{ marginBottom: 16 }}>
        <AccountBadge onOpenSettings={() => switchTab("settings")} />
      </div>

      <nav className="tabs" aria-label="主导航">
        <TabButton active={tab === "home"} onClick={() => switchTab("home")}>
          主页
        </TabButton>
        <TabButton active={tab === "learn"} onClick={() => switchTab("learn")}>
          学习
        </TabButton>
        <TabButton active={tab === "table"} onClick={() => switchTab("table")}>
          查词
        </TabButton>
        <TabButton active={tab === "leaderboard"} onClick={() => switchTab("leaderboard")}>
          排行
        </TabButton>
        <TabButton active={tab === "friends"} onClick={() => switchTab("friends")}>
          好友
        </TabButton>
        <TabButton active={tab === "settings"} onClick={() => switchTab("settings")}>
          设置
        </TabButton>
      </nav>

      <div>
        {visited.has("home") && (
          <TabPanel active={tab === "home"}>
            <MemoTraining active={tab === "home"} />
          </TabPanel>
        )}
        {visited.has("learn") && (
          <TabPanel active={tab === "learn"}>
            <MemoLearnScreen active={tab === "learn"} />
          </TabPanel>
        )}
        {visited.has("table") && (
          <TabPanel active={tab === "table"}>
            <MemoVerbTable />
          </TabPanel>
        )}
        {visited.has("leaderboard") && (
          <TabPanel active={tab === "leaderboard"}>
            <MemoLeaderboardPage />
          </TabPanel>
        )}
        {visited.has("friends") && (
          <TabPanel active={tab === "friends"}>
            <MemoFriendsPage />
          </TabPanel>
        )}
        {visited.has("settings") && (
          <TabPanel active={tab === "settings"}>
            <MemoSettingsScreen themeMode={theme.mode} onThemeChange={theme.changeTheme} />
          </TabPanel>
        )}
      </div>

      {mode === undefined && <ModeSelectModal onChoose={chooseMode} />}
      <SyncConflictModal />
    </main>
  );
}

/** 标签页面板：首次访问后保持挂载，仅用 display 控制显隐，避免反复卸载重渲染 */
function TabPanel({ active, children }: { active: boolean; children: ReactNode }) {
  return <div style={{ display: active ? "block" : "none" }}>{children}</div>;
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
