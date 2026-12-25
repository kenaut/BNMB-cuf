import { useEffect, useState } from "react";
import { accountDisplayName } from "../account/mode";
import { useAccount } from "../account/AccountProvider";
import { useAuth } from "../auth/AuthProvider";
import type { RepairChallenge } from "../api/client";
import { useEconomy } from "../economy/EconomyProvider";
import { containsSensitiveWord } from "../profile/sensitive";
import {
  loadProgress,
  PROGRESS_CHANGED_EVENT,
  saveProgress,
  SETTINGS_APPLIED_EVENT,
} from "../storage/persistence";
import { syncStatusLabel, type SyncStatus } from "../sync/status";
import { useSync } from "../sync/SyncProvider";
import { toLocalDate } from "../training/streak";
import { Avatar, AVATAR_PRESETS, readImageAsAvatar } from "./Avatar";
import MakeupChallenge from "./MakeupChallenge";
import StreakCalendar from "./StreakCalendar";

/** 同步状态标签配色（与设置页共用同步状态文案） */
const STATUS_COLOR: Record<SyncStatus, { color: string; background: string }> = {
  idle: { color: "var(--text-secondary)", background: "var(--surface)" },
  syncing: { color: "var(--accent)", background: "var(--accent-bg)" },
  synced: { color: "var(--success)", background: "var(--success-bg)" },
  offline: { color: "var(--text-secondary)", background: "var(--surface)" },
  error: { color: "var(--danger)", background: "var(--danger-bg)" },
  "needs-confirm": { color: "var(--danger)", background: "var(--danger-bg)" },
  "needs-login": { color: "var(--danger)", background: "var(--danger-bg)" },
};

/** 简约编辑铅笔（SVG） */
function PencilIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4L16.5 3.5z"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** 火焰连胜：今天已学习 → 点亮；今天还没学 → 灰暗（天数仍显示 current） */
export function StreakFlame({
  current,
  longest,
  lastStudyDate,
  large,
}: {
  current: number;
  longest: number;
  lastStudyDate: string | null;
  large?: boolean;
}) {
  const { wallet, refresh: refreshEconomy } = useEconomy();
  const authoritative = wallet && (wallet.repairs.length > 0 || wallet.checkins.length > 0)
    ? wallet.streak
    : null;
  const displayCurrent = authoritative?.current ?? current;
  const displayLongest = authoritative?.longest ?? longest;
  const displayLastStudyDate = authoritative?.lastStudyDate ?? lastStudyDate;
  const lit = displayLastStudyDate !== null && displayLastStudyDate === toLocalDate(Date.now());
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [challenge, setChallenge] = useState<RepairChallenge | null>(null);
  return (
    <>
      <button
        type="button"
        onClick={() => setCalendarOpen(true)}
        aria-label="查看连胜日历"
        title="查看连胜日历"
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 4,
          border: "none",
          background: "none",
          padding: 0,
          cursor: "pointer",
          textAlign: "left",
          color: "inherit",
          font: "inherit",
        }}
      >
        <svg
          width={large ? 36 : 24}
          height={large ? 36 : 24}
          viewBox="0 0 24 24"
          aria-hidden
          style={{ opacity: lit ? 1 : 0.4, filter: lit ? "none" : "grayscale(1)" }}
        >
          <path
            d="M12 2c1 4-3 5-3 9a3 3 0 0 0 6 .5C16.5 10 18 11.5 18 14a6 6 0 1 1-12 0c0-5 5-7 6-12z"
            style={{ fill: lit ? "var(--flame-outer)" : "var(--text-tertiary)" }}
          />
          <path d="M12 22a3.5 3.5 0 0 1-3.5-3.5c0-2 2-3 3.5-6 1.5 3 3.5 4 3.5 6A3.5 3.5 0 0 1 12 22z"
            style={{ fill: lit ? "var(--flame-inner)" : "var(--flame-off-inner)" }} />
        </svg>
        <span>
          <b style={{ fontSize: large ? 26 : 18, color: lit ? "var(--flame-text)" : "var(--text-tertiary)" }}>
            {displayCurrent} 天
          </b>
          <span style={{ display: "block", fontSize: 12, color: "var(--text-tertiary)" }}>
            火花连胜 · 最长 {displayLongest} 天
          </span>
        </span>
      </button>
      {calendarOpen && (
        <StreakCalendar
          current={displayCurrent}
          longest={displayLongest}
          lastStudyDate={displayLastStudyDate}
          onClose={() => setCalendarOpen(false)}
          onStartChallenge={setChallenge}
        />
      )}
      {challenge && (
        <MakeupChallenge
          challenge={challenge}
          onCancel={() => setChallenge(null)}
          onSuccess={() => {
            setChallenge(null);
            void refreshEconomy();
          }}
        />
      )}
    </>
  );
}

/** 头像选择弹窗：内置头像 / 上传本地图片 / 恢复默认 */
function AvatarPicker({
  current,
  onPick,
  onClose,
}: {
  current?: string;
  onPick: (avatar?: string) => void;
  onClose: () => void;
}) {
  const [error, setError] = useState<string | null>(null);

  const upload = async (file: File | undefined) => {
    if (!file) return;
    try {
      onPick(await readImageAsAvatar(file));
    } catch (err) {
      setError(err instanceof Error ? err.message : "图片处理失败");
    }
  };

  return (
    <div
      className="overlay-fade"
      style={{
        position: "fixed",
        inset: 0,
        backgroundColor: "var(--overlay)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
        zIndex: 100,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="更换头像"
        className="modal-pop"
        style={{
          backgroundColor: "var(--surface)",
          borderRadius: 12,
          padding: 24,
          maxWidth: 440,
          width: "100%",
        }}
      >
        <h2 style={{ margin: "0 0 4px", fontSize: 20 }}>更换头像</h2>
        <p style={{ margin: "0 0 16px", fontSize: 13, color: "var(--text-secondary)" }}>
          选择内置头像，或上传一张本地图片（自动压缩，仅保存在本设备）。
        </p>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 10 }}>
          {AVATAR_PRESETS.map((preset) => {
            const active = current === preset.id;
            return (
              <button
                key={preset.id}
                onClick={() => onPick(preset.id)}
                aria-pressed={active}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: 4,
                  cursor: "pointer",
                  padding: "10px 4px",
                  borderRadius: 8,
                  backgroundColor: active ? "var(--accent-bg)" : "var(--surface)",
                  border: active ? "2px solid var(--accent)" : "1px solid var(--border)",
                  color: "var(--text)",
                }}
              >
                <Avatar avatar={preset.id} size={40} />
                <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                  {preset.label}
                </span>
              </button>
            );
          })}
        </div>

        {error && (
          <p style={{ margin: "12px 0 0", fontSize: 13, color: "var(--danger)" }}>{error}</p>
        )}

        <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 20, flexWrap: "wrap" }}>
          <label
            style={{
              cursor: "pointer",
              fontSize: 14,
              padding: "8px 16px",
              borderRadius: 6,
              border: "1px solid var(--border)",
              backgroundColor: "var(--surface-subtle)",
            }}
          >
            上传本地图片
            <input
              type="file"
              accept="image/*"
              style={{ display: "none" }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                setError(null);
                void upload(file);
              }}
            />
          </label>
          <button
            onClick={() => onPick(undefined)}
            style={{
              cursor: "pointer",
              fontSize: 14,
              padding: "8px 16px",
              borderRadius: 6,
              border: "1px solid var(--border)",
              backgroundColor: "var(--surface)",
              color: "var(--text)",
            }}
          >
            恢复默认
          </button>
          <button
            onClick={onClose}
            style={{ marginLeft: "auto", ...linkBtnStyle, fontSize: 14 }}
          >
            完成
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * 主页信息卡：账户身份（类型 / 用户名 / 同步状态）+ 昵称、头像、累计进度、火花连胜。
 * 原顶部账户栏已合并到本卡片，主页只保留一处身份信息。
 */
export default function ProfileCard({ onOpenSettings }: { onOpenSettings?: () => void }) {
  const { type, user, identity } = useAccount();
  const { refresh } = useAuth();
  const { status } = useSync();
  const [progress, setProgress] = useState(() => loadProgress());
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [picking, setPicking] = useState(false);
  const [nicknameError, setNicknameError] = useState<string | null>(null);
  const [reconnecting, setReconnecting] = useState(false);

  // 同步结果 / 设置应用后刷新展示（与同步状态保持同源）
  useEffect(() => {
    const refreshProfile = () => setProgress(loadProgress());
    window.addEventListener(PROGRESS_CHANGED_EVENT, refreshProfile);
    window.addEventListener(SETTINGS_APPLIED_EVENT, refreshProfile);
    return () => {
      window.removeEventListener(PROGRESS_CHANGED_EVENT, refreshProfile);
      window.removeEventListener(SETTINGS_APPLIED_EVENT, refreshProfile);
    };
  }, []);

  const isCloud = type === "cloud" || type === "cloud-offline" || type === "cloud-expired";
  const username = user?.username ?? identity?.username;
  const accountDetail = isCloud
    ? `BNMB Cloudflare User${username ? ` · @${username}` : ""}`
    : `${accountDisplayName(type)} · 数据保存在当前设备`;

  const reconnect = async () => {
    if (reconnecting) return;
    setReconnecting(true);
    try {
      await refresh();
    } finally {
      setReconnecting(false);
    }
  };

  const saveNickname = () => {
    const nickname = draft.trim().slice(0, 24) || "学习者";
    if (containsSensitiveWord(nickname)) {
      setNicknameError("昵称包含不适宜的内容，请修改后再保存。");
      return;
    }
    const current = loadProgress();
    const next = { ...current, profile: { ...current.profile, nickname } };
    if (saveProgress(next)) setProgress(next);
    setNicknameError(null);
    setEditing(false);
  };

  const saveAvatar = (avatar?: string) => {
    const current = loadProgress();
    const next = { ...current, profile: { ...current.profile, avatar } };
    if (saveProgress(next)) setProgress(next);
    setPicking(false);
  };

  return (
    <>
      <section
        style={{
          backgroundColor: "var(--surface)",
          border: "1px solid var(--border)",
          borderRadius: 8,
          padding: "16px 20px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
          <button
            onClick={() => setPicking(true)}
            aria-label="更换头像"
            title="更换头像"
            style={{
              border: "none",
              background: "none",
              padding: 0,
              cursor: "pointer",
              borderRadius: "50%",
              lineHeight: 0,
            }}
          >
            <Avatar avatar={progress.profile.avatar} />
          </button>
          <div style={{ minWidth: 0 }}>
            {editing ? (
              <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                <input
                  autoFocus
                  value={draft}
                  maxLength={24}
                  onChange={(e) => {
                    setDraft(e.target.value);
                    setNicknameError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") saveNickname();
                    if (e.key === "Escape") {
                      setNicknameError(null);
                      setEditing(false);
                    }
                  }}
                  style={{
                    fontSize: 16,
                    padding: "2px 8px",
                    border: "1px solid var(--accent)",
                    borderRadius: 6,
                    outline: "none",
                    width: 140,
                  }}
                />
                <button onClick={saveNickname} style={linkBtnStyle}>保存</button>
              </span>
            ) : (
              <span style={{ fontSize: 18, fontWeight: 700 }}>
                {progress.profile.nickname}
                <button
                  onClick={() => {
                    setDraft(progress.profile.nickname);
                    setNicknameError(null);
                    setEditing(true);
                  }}
                  style={linkBtnStyle}
                  aria-label="编辑昵称"
                >
                  <PencilIcon />
                </button>
              </span>
            )}
            {nicknameError && (
              <p role="alert" style={{ margin: "4px 0 0", fontSize: 12, color: "var(--danger)" }}>
                {nicknameError}
              </p>
            )}
            {type !== "undecided" && (
              <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>{accountDetail}</div>
            )}
            <div style={{ fontSize: 13, color: "var(--text-secondary)" }}>
              已完成 {progress.totalSessions} 局 · {progress.totalQuestions} 题
            </div>
            <button
              onClick={() => setPicking(true)}
              style={{ ...linkBtnStyle, padding: "2px 0", fontSize: 12 }}
            >
              更换头像
            </button>
          </div>
        </div>

        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-end",
            gap: 8,
            marginLeft: "auto",
          }}
        >
          <StreakFlame
            current={progress.streak.current}
            longest={progress.streak.longest}
            lastStudyDate={progress.streak.lastStudyDate}
            large
          />

          {type === "cloud" && (
            <span style={{ ...statusChipStyle, ...STATUS_COLOR[status] }}>
              {syncStatusLabel(status)}
            </span>
          )}

          {type === "cloud-offline" && (
            <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ ...statusChipStyle, ...STATUS_COLOR.offline }}>
                {syncStatusLabel("offline")}
              </span>
              <button
                type="button"
                onClick={() => void reconnect()}
                disabled={reconnecting}
                style={smallButtonStyle}
              >
                {reconnecting ? "连接中…" : "重新连接"}
              </button>
            </span>
          )}

          {type === "cloud-expired" && (
            <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ ...statusChipStyle, ...STATUS_COLOR["needs-login"] }}>
                {syncStatusLabel("needs-login")}
              </span>
              {onOpenSettings && (
                <button type="button" onClick={onOpenSettings} style={smallButtonStyle}>
                  重新登录
                </button>
              )}
            </span>
          )}
        </div>
      </section>

      {picking && (
        <AvatarPicker
          current={progress.profile.avatar}
          onPick={saveAvatar}
          onClose={() => setPicking(false)}
        />
      )}
    </>
  );
}

const linkBtnStyle: React.CSSProperties = {
  border: "none",
  background: "none",
  color: "var(--accent)",
  cursor: "pointer",
  fontSize: 13,
  padding: "0 4px",
};

const statusChipStyle: React.CSSProperties = {
  padding: "2px 10px",
  borderRadius: 999,
  fontSize: 12,
  border: "1px solid var(--border-muted)",
  whiteSpace: "nowrap",
};

const smallButtonStyle: React.CSSProperties = {
  minHeight: 28,
  padding: "2px 10px",
  fontSize: 12,
  borderRadius: 6,
  border: "1px solid var(--border)",
  backgroundColor: "var(--surface)",
  color: "var(--text)",
  cursor: "pointer",
  whiteSpace: "nowrap",
};
