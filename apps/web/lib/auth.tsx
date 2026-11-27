"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, tokenStore } from "./api";

export interface User { id: string; email: string; fullName: string; roles: string[] }
interface AuthState {
  user: User | null;
  loading: boolean;
  login(email: string, password: string): Promise<User>;
  register(email: string, password: string, fullName: string): Promise<User>;
  logout(): Promise<void>;
  has(...roles: string[]): boolean;
}
const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const token = useSyncExternalStore(tokenStore.subscribe, () => tokenStore.get()?.accessToken ?? null, () => null);
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  // Wait for hydration: the server snapshot of the token store is always null, so deciding "logged out"
  // before the first client render would wrongly bounce a logged-in user on a hard reload.
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);

  useEffect(() => {
    if (!ready) return;
    let alive = true;
    if (!token) {
      setUser(null);
      setLoading(false);
      return;
    }
    api<{ data: User }>("/auth/me")
      .then((r) => alive && setUser(r.data))
      .catch(() => alive && setUser(null))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [token, ready]);

  const finish = useCallback((d: { user: User; accessToken: string; refreshToken: string }) => {
    tokenStore.set({ accessToken: d.accessToken, refreshToken: d.refreshToken });
    setUser(d.user);
    qc.clear();
    return d.user;
  }, [qc]);

  const value = useMemo<AuthState>(() => ({
    user,
    loading,
    login: async (email, password) => finish((await api<{ data: never }>("/auth/login", { method: "POST", body: { email, password }, auth: false })).data),
    register: async (email, password, fullName) => finish((await api<{ data: never }>("/auth/register", { method: "POST", body: { email, password, fullName }, auth: false })).data),
    logout: async () => {
      const t = tokenStore.get();
      if (t) await api("/auth/logout", { method: "POST", body: { refreshToken: t.refreshToken }, auth: false }).catch(() => {});
      tokenStore.set(null);
      setUser(null);
      qc.clear();
    },
    has: (...roles) => !!user && roles.some((r) => user.roles.includes(r)),
  }), [user, loading, finish, qc]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const c = useContext(Ctx);
  if (!c) throw new Error("useAuth outside AuthProvider");
  return c;
}
