import { useEffect, useState } from "react";

export type AppRoute =
  | { page: "home"; query: URLSearchParams; anchor?: string }
  | { page: "board"; query: URLSearchParams; anchor?: string }
  | { page: "quest"; questId: string; query: URLSearchParams; anchor?: string }
  | { page: "gpus"; query: URLSearchParams; anchor?: string }
  | { page: "publish"; query: URLSearchParams; anchor?: string }
  | { page: "agent"; query: URLSearchParams; anchor?: string }
  | { page: "rules"; query: URLSearchParams; anchor?: string };

export function parseLocation(loc: Location = window.location): AppRoute {
  const hash = loc.hash || "";
  let rawPath = loc.pathname || "/";
  let rawSearch = loc.search || "";
  let anchor: string | undefined;

  if (hash.startsWith("#/")) {
    const hashBody = hash.slice(1);
    const [pathAndSearch, hashAnchor] = hashBody.split("#");
    const qIdx = pathAndSearch.indexOf("?");
    if (qIdx >= 0) {
      rawPath = pathAndSearch.slice(0, qIdx);
      rawSearch = pathAndSearch.slice(qIdx);
    } else {
      rawPath = pathAndSearch;
    }
    if (hashAnchor) anchor = hashAnchor;
  } else if (hash.startsWith("#") && hash.length > 1) {
    anchor = hash.slice(1);
  }

  const normalized = rawPath.replace(/\/+$/, "") || "/";
  const query = new URLSearchParams(rawSearch);

  const questMatch = normalized.match(/^\/(?:q|quests)\/([^/]+)$/);
  if (questMatch) {
    return {
      page: "quest",
      questId: decodeURIComponent(questMatch[1]),
      query,
      anchor,
    };
  }

  if (normalized === "/board") {
    return { page: "board", query, anchor };
  }
  if (normalized === "/gpus") {
    return { page: "gpus", query, anchor };
  }
  if (normalized === "/new" || normalized === "/publish") {
    return { page: "publish", query, anchor };
  }
  if (normalized === "/agent") {
    return { page: "agent", query, anchor };
  }
  if (normalized === "/rules") {
    return { page: "rules", query, anchor };
  }

  return { page: "home", query, anchor };
}

export function questPath(questId: string): string {
  return `/q/${encodeURIComponent(questId)}`;
}

export function navigate(to: string, options: { replace?: boolean } = {}): void {
  const target = to.startsWith("#/") ? to.slice(1) : to;
  if (options.replace) {
    window.history.replaceState(null, "", target);
  } else {
    window.history.pushState(null, "", target);
  }
  window.dispatchEvent(new Event("lab-relay:navigate"));

  const hashIdx = target.indexOf("#");
  if (hashIdx >= 0) {
    const anchorId = target.slice(hashIdx + 1);
    window.setTimeout(() => {
      const el = document.getElementById(anchorId);
      if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 60);
  } else {
    window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
  }
}

export function useRoute(): AppRoute {
  const [route, setRoute] = useState<AppRoute>(() => parseLocation());

  useEffect(() => {
    const onChange = () => setRoute(parseLocation());
    window.addEventListener("popstate", onChange);
    window.addEventListener("hashchange", onChange);
    window.addEventListener("lab-relay:navigate", onChange);
    return () => {
      window.removeEventListener("popstate", onChange);
      window.removeEventListener("hashchange", onChange);
      window.removeEventListener("lab-relay:navigate", onChange);
    };
  }, []);

  return route;
}
