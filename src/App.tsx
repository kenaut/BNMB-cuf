import { memo, useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { AccountProvider, useAccount } from "./account/AccountProvider";
import { AuthProvider } from "./auth/AuthProvider";
import AccountChooser from "./components/AccountChooser";
import AccountSyncScreen from "./components/AccountSyncScreen";
import ClassifyTraining from "./components/ClassifyTraining";
import GrammarTraining from "./components/GrammarTraining";
import FriendsPage from "./components/FriendsPage";
import LearnHub from "./components/LearnHub";
import LeaderboardPage from "./components/LeaderboardPage";
import SettingsScreen, { ModeSelectModal } from "./components/SettingsScreen";
import ShopPage from "./components/ShopPage";
import SyncConflictModal from "./components/SyncConflictModal";
import Training, { type PracticeActivity } from "./training/Training";
import VerbTable from "./components/VerbTable";
import { EconomyProvider } from "./economy/EconomyProvider";
import { loadProgress, saveProgress } from "./storage/persistence";
import type { PracticeMode } from "./storage/progress";
import { SyncProvider, useSync } from "./sync/SyncProvider";
import { useTheme } from "./theme/useTheme";

type Tab =
  | "home"
  | "learn"
  | "classify"
  | "grammar"
  | "table"
  | "leaderboard"
  | "friends"
  | "shop"
  | "settings";

/** 标签页切换时淡出 / 淡入的时长（毫秒） */
const TAB_FADE_MS = 140;
/** 新页面从左侧滑入的时长（毫秒，需与 CSS 动画一致） */
const TAB_SLIDE_MS = 280;

// 各标签页保持挂载后，缓存组件实例：切换标签时未变化的页面不再重复渲染
const MemoTraining = memo(Training);
const MemoLearnHub = memo(LearnHub);
const MemoClassifyTraining = memo(ClassifyTraining);
const MemoGrammarTraining = memo(GrammarTraining);
const MemoVerbTable = memo(VerbTable);
const MemoLeaderboardPage = memo(LeaderboardPage);
const MemoFriendsPage = memo(FriendsPage);
const MemoShopPage = memo(ShopPage);
const MemoSettingsScreen = memo(SettingsScreen);

/** 应用根：登录状态 → 账户模式 → 云同步（本地模式不触发同步） */
export default function App() {
  return (
    <AuthProvider>
      <AccountProvider>
        <SyncProvider>
          <EconomyProvider>
            <AppGate />
          </EconomyProvider>
        </SyncProvider>
      </AccountProvider>
    </AuthProvider>
  );
}

/** 首次进入门禁：加载中 / 账户选择页 / 登录后首次同步 / 主界面 */
function AppGate() {
  const { entry, type } = useAccount();
  const { initialSyncDone } = useSync();
  // 同步失败或离线时允许用户先进入主界面（本机数据仍可用）
  const [skipSync, setSkipSync] = useState(false);
  // 进入云端模式后加载页至少展示 600ms，避免同步瞬间完成时闪一下就跳走
  const [gateHeldLongEnough, setGateHeldLongEnough] = useState(true);

  useEffect(() => {
    if (type !== "cloud") return;
    setGateHeldLongEnough(false);
    const timer = window.setTimeout(() => setGateHeldLongEnough(true), 600);
    return () => window.clearTimeout(timer);
  }, [type]);

  if (entry === "loading") {
    return (
      <main className="app-shell">
        <p style={{ fontSize: 14, color: "var(--text-secondary)" }}>正在检查账户状态…</p>
      </main>
    );
  }
  if (entry === "chooser") return <AccountChooser />;
  // 云端账户登录后先完成首次同步（或处理冲突）再进入主界面
  if (type === "cloud" && !skipSync && (!initialSyncDone || !gateHeldLongEnough)) {
    return (
      <>
        <AccountSyncScreen onSkip={() => setSkipSync(true)} />
        <SyncConflictModal />
      </>
    );
  }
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
  // 练习进行中：隐藏站点标题、账户信息与标签栏，题目区占满视口
  const [immersive, setImmersive] = useState(false);
  // 全屏练习时的活动类型，用于标题下方展示模式信息
  const [activity, setActivity] = useState<PracticeActivity>("scored");
  const theme = useTheme();
  /** 标签切换时的淡出 / 淡入过渡（旧页面淡出，新页面从左侧滑入） */
  const [fading, setFading] = useState(false);
  /** 新页面入场动画开关：切换完成后重新触发从左侧滑入 */
  const [entering, setEntering] = useState(false);
  const tabRef = useRef<Tab>("home");
  tabRef.current = tab;
  const immersiveRef = useRef(immersive);
  immersiveRef.current = immersive;
  const fadingRef = useRef(false);
  const fadeTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (fadeTimerRef.current !== null) window.clearTimeout(fadeTimerRef.current);
    },
    [],
  );

  const handleImmersiveChange = useCallback(
    (value: boolean, nextActivity: PracticeActivity = "scored") => {
      setImmersive(value);
      if (value) setActivity(nextActivity);
    },
    [],
  );

  const switchTab = useCallback((next: Tab) => {
    if (immersiveRef.current) return;
    if (tabRef.current === next || fadingRef.current) return;
    fadingRef.current = true;
    setFading(true);
    setEntering(false);
    // 先淡出旧页面，再切换标签并用「从左侧滑入」动画呈现新页面
    fadeTimerRef.current = window.setTimeout(() => {
      fadeTimerRef.current = null;
      setVisited((prev) => (prev.has(next) ? prev : new Set(prev).add(next)));
      setTab(next);
      fadingRef.current = false;
      setFading(false);
      setEntering(true);
      fadeTimerRef.current = window.setTimeout(() => {
        fadeTimerRef.current = null;
        setEntering(false);
      }, TAB_SLIDE_MS);
    }, TAB_FADE_MS);
  }, []);

  /** 信息卡上的「重新登录」跳到设置页 */
  const openSettings = useCallback(() => switchTab("settings"), [switchTab]);

  const chooseMode = (m: PracticeMode) => {
    saveProgress({ ...loadProgress(), practiceMode: m });
    setMode(m);
  };

  return (
    <main className={immersive ? "app-shell app-shell-immersive" : "app-shell"}>
      {/* 练习全屏时保留标题，仅隐藏副标题、账户信息与标签栏 */}
      <h1 style={immersive ? { fontSize: 22, margin: 0 } : { marginBottom: 4 }}>
        变にまび
      </h1>
      {immersive && (
        <p style={{ margin: "6px 0 14px", fontSize: 13, color: "var(--text-secondary)" }}>
          {activity === "wrong"
            ? "错题练习 · 不计分"
            : activity === "free"
              ? "自由练习 · 不计分"
              : activity === "classify"
                ? "形辩训练 · 计分训练（XP 50%）"
                : activity === "grammar"
                  ? "活用训练 · 计分训练"
                : `${mode === "free" ? "自由模式" : "闯关模式"} · 计分训练`}
        </p>
      )}
      {!immersive && (
        <>
          <p className="subtitle">天天变，烦不烦？</p>

          <nav className="tabs" aria-label="主导航">
            <TabButton active={tab === "home"} onClick={() => switchTab("home")}>
              主页
            </TabButton>
            <TabButton active={tab === "learn"} onClick={() => switchTab("learn")}>
              学习
            </TabButton>
            <TabButton active={tab === "classify"} onClick={() => switchTab("classify")}>
              形辩
            </TabButton>
            <TabButton active={tab === "grammar"} onClick={() => switchTab("grammar")}>
              活用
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
            <TabButton active={tab === "shop"} onClick={() => switchTab("shop")}>
              商城
            </TabButton>
            <TabButton active={tab === "settings"} onClick={() => switchTab("settings")}>
              设置
            </TabButton>
          </nav>
        </>
      )}

      {/* 页面容器：切换标签时旧页面淡出，新页面从左侧滑入，内容仍保持挂载 */}
      <div
        className={entering ? "page-slide-in" : undefined}
        style={{
          opacity: fading ? 0 : 1,
          transition: `opacity ${TAB_FADE_MS}ms var(--ease-out)`,
        }}
      >
        {visited.has("home") && (
          <TabPanel active={tab === "home"}>
            <MemoTraining
              active={tab === "home"}
              onImmersiveChange={handleImmersiveChange}
              onOpenSettings={openSettings}
            />
          </TabPanel>
        )}
        {visited.has("learn") && (
          <TabPanel active={tab === "learn"}>
            <MemoLearnHub active={tab === "learn"} />
          </TabPanel>
        )}
        {visited.has("classify") && (
          <TabPanel active={tab === "classify"}>
            <MemoClassifyTraining
              active={tab === "classify"}
              onImmersiveChange={handleImmersiveChange}
            />
          </TabPanel>
        )}
        {visited.has("grammar") && (
          <TabPanel active={tab === "grammar"}>
            <MemoGrammarTraining
              active={tab === "grammar"}
              onImmersiveChange={handleImmersiveChange}
            />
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
        {visited.has("shop") && (
          <TabPanel active={tab === "shop"}>
            <MemoShopPage />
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
