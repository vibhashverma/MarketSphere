"use client";
import { useQuery } from "@tanstack/react-query";
import { api, qs, type Paged } from "./api";

/** Paged list query with stable cache keys. */
export function usePaged<T>(key: string, path: string, params: Record<string, string | number | undefined | null> = {}, enabled = true) {
  return useQuery({
    queryKey: [key, params],
    queryFn: () => api<Paged<T> & Record<string, unknown>>(`${path}${qs({ pageSize: 15, ...params })}`),
    placeholderData: (p) => p,
    enabled,
  });
}
