import { jsonFetch } from "./api-core";

export interface NoticeSection {
  title: string;
  body: string;
}

export interface AboutNotices {
  available: boolean;
  sections: NoticeSection[];
}

/** The server's own version, as /api/health reports it. */
export async function fetchAppVersion(): Promise<string> {
  const health = await jsonFetch<{ version?: string }>("/api/health");
  return typeof health.version === "string" ? health.version : "";
}

export async function fetchNotices(): Promise<AboutNotices> {
  const res = await jsonFetch<{ ok: boolean; data: AboutNotices }>("/api/about/notices");
  return res.data;
}

