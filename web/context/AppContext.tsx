import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  GpuProfile,
  PersonalToken,
  Quest,
  SseEvent,
  User,
} from "../../shared";
import { api, formatApiError, subscribeEvents, type SseConnectionState } from "../api";
import { getTurnInfo } from "../lib/format";

export interface ToastMessage {
  id: string;
  kind: "success" | "error" | "warn";
  message: string;
  detail?: string;
}

interface AppContextValue {
  user: User | null;
  needsBootstrap: boolean;
  authLoading: boolean;
  users: User[];
  gpus: GpuProfile[];
  quests: Quest[];
  tokens: PersonalToken[];
  dataLoading: boolean;
  sseStatus: SseConnectionState;
  toasts: ToastMessage[];
  myGpus: GpuProfile[];
  actionRequiredQuests: Array<{ quest: Quest; reason: string; priority: number }>;
  hasIdleGpuNow: boolean;
  hasActiveToken: boolean;
  pushToast: (kind: ToastMessage["kind"], message: string, detail?: string) => void;
  dismissToast: (id: string) => void;
  refreshAuth: () => Promise<void>;
  refreshAll: () => Promise<void>;
  refreshQuests: () => Promise<void>;
  refreshGpus: () => Promise<void>;
  refreshTokens: () => Promise<void>;
  setAuthenticatedUser: (user: User) => void;
  logout: () => Promise<void>;
  subscribeQuestUpdate: (fn: (ev: Extract<SseEvent, { type: "quest.updated" }>) => void) => () => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [needsBootstrap, setNeedsBootstrap] = useState(false);
  const [authLoading, setAuthLoading] = useState(true);

  const [users, setUsers] = useState<User[]>([]);
  const [gpus, setGpus] = useState<GpuProfile[]>([]);
  const [quests, setQuests] = useState<Quest[]>([]);
  const [tokens, setTokens] = useState<PersonalToken[]>([]);
  const [dataLoading, setDataLoading] = useState(false);

  const [sseStatus, setSseStatus] = useState<SseConnectionState>("idle");
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const questListenersRef = useRef(
    new Set<(ev: Extract<SseEvent, { type: "quest.updated" }>) => void>(),
  );

  const pushToast = useCallback(
    (kind: ToastMessage["kind"], message: string, detail?: string) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-2), { id, kind, message, detail }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4200);
    },
    [],
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const refreshAuth = useCallback(async () => {
    setAuthLoading(true);
    try {
      const me = await api.getMe();
      setUser(me.user);
      setNeedsBootstrap(me.needsBootstrap);
    } catch (err) {
      setUser(null);
      const { message } = formatApiError(err);
      pushToast("error", message);
    } finally {
      setAuthLoading(false);
    }
  }, [pushToast]);

  const refreshQuests = useCallback(async () => {
    try {
      const res = await api.listQuests();
      setQuests(res.quests);
    } catch {
      // Handled by caller or auth check
    }
  }, []);

  const refreshGpus = useCallback(async () => {
    try {
      const res = await api.listGpus();
      setGpus(res.gpus);
    } catch {
      // Handled gracefully
    }
  }, []);

  const refreshTokens = useCallback(async () => {
    try {
      const res = await api.listTokens();
      setTokens(res.tokens);
    } catch {
      // Handled gracefully
    }
  }, []);

  const refreshAll = useCallback(async () => {
    setDataLoading(true);
    try {
      const [uRes, gRes, qRes, tRes] = await Promise.all([
        api.listUsers(),
        api.listGpus(),
        api.listQuests(),
        api.listTokens(),
      ]);
      setUsers(uRes.users);
      setGpus(gRes.gpus);
      setQuests(qRes.quests);
      setTokens(tRes.tokens);
    } catch (err) {
      const { message, next } = formatApiError(err);
      pushToast("error", message, next);
    } finally {
      setDataLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void refreshAuth();
  }, [refreshAuth]);

  useEffect(() => {
    if (!user) {
      setUsers([]);
      setGpus([]);
      setQuests([]);
      setTokens([]);
      setSseStatus("idle");
      return;
    }

    void refreshAll();

    const unsubscribe = subscribeEvents({
      onStatusChange: (status) => setSseStatus(status),
      onEvent: (event) => {
        if (event.type === "quest.updated") {
          void refreshQuests();
          for (const listener of questListenersRef.current) {
            listener(event);
          }
        } else if (event.type === "gpu.updated") {
          void refreshGpus();
        }
      },
      onPoll: () => {
        void refreshQuests();
        void refreshGpus();
        const synthetic: Extract<SseEvent, { type: "quest.updated" }> = {
          type: "quest.updated",
          questId: "*",
          state: "open",
          version: 0,
          eventType: "comment",
          actorId: "",
          summary: "",
          ts: new Date().toISOString(),
        };
        for (const listener of questListenersRef.current) {
          listener(synthetic);
        }
      },
    });

    return () => {
      unsubscribe();
    };
  }, [user, refreshAll, refreshQuests, refreshGpus]);

  const setAuthenticatedUser = useCallback((nextUser: User) => {
    setUser(nextUser);
    setNeedsBootstrap(false);
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // Clear local state regardless
    }
    setUser(null);
    setUsers([]);
    setGpus([]);
    setQuests([]);
    setTokens([]);
    pushToast("success", "已退出委托厅");
  }, [pushToast]);

  const subscribeQuestUpdate = useCallback(
    (fn: (ev: Extract<SseEvent, { type: "quest.updated" }>) => void) => {
      questListenersRef.current.add(fn);
      return () => {
        questListenersRef.current.delete(fn);
      };
    },
    [],
  );

  const myGpus = useMemo(
    () => (user ? gpus.filter((g) => g.userId === user.id) : []),
    [gpus, user],
  );

  const actionRequiredQuests = useMemo(() => {
    if (!user) return [];
    const list: Array<{ quest: Quest; reason: string; priority: number }> = [];
    for (const q of quests) {
      const turn = getTurnInfo(q, user.id);
      if (turn.isTurn) {
        list.push({ quest: q, reason: turn.reason, priority: turn.priority });
      }
    }
    list.sort((a, b) => a.priority - b.priority || b.quest.updatedAt.localeCompare(a.quest.updatedAt));
    return list;
  }, [quests, user]);

  const hasIdleGpuNow = useMemo(
    () => gpus.some((g) => g.visible && g.status === "idle_now"),
    [gpus],
  );

  const hasActiveToken = useMemo(
    () => tokens.some((t) => !t.revokedAt),
    [tokens],
  );

  const value = useMemo<AppContextValue>(
    () => ({
      user,
      needsBootstrap,
      authLoading,
      users,
      gpus,
      quests,
      tokens,
      dataLoading,
      sseStatus,
      toasts,
      myGpus,
      actionRequiredQuests,
      hasIdleGpuNow,
      hasActiveToken,
      pushToast,
      dismissToast,
      refreshAuth,
      refreshAll,
      refreshQuests,
      refreshGpus,
      refreshTokens,
      setAuthenticatedUser,
      logout,
      subscribeQuestUpdate,
    }),
    [
      user,
      needsBootstrap,
      authLoading,
      users,
      gpus,
      quests,
      tokens,
      dataLoading,
      sseStatus,
      toasts,
      myGpus,
      actionRequiredQuests,
      hasIdleGpuNow,
      hasActiveToken,
      pushToast,
      dismissToast,
      refreshAuth,
      refreshAll,
      refreshQuests,
      refreshGpus,
      refreshTokens,
      setAuthenticatedUser,
      logout,
      subscribeQuestUpdate,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp must be used within AppProvider");
  return ctx;
}
