import { endpoint, request } from "@/lib/api";

/**
 * Signing in from inside the Feishu client, the way Feishu's own apps open already signed in. The page runs in
 * Feishu's webview, asks Feishu's JSSDK for a one-time code for the person already signed in there, and trades it
 * for a session; nothing navigates away, and nobody clicks a button.
 */

const JSSDK_URL = "https://lf-scm-cn.feishucdn.com/lark/op/h5-js-sdk-1.5.48.js";
/** Remembers, for this tab, that the automatic redirect sign-in was already tried, so a refusal cannot loop. */
const REDIRECT_ATTEMPT_KEY = "yfp:feishu-redirect-sign-in";
const REDIRECT_RETRY_MS = 2 * 60 * 1000;

type FeishuAccessResult = { code?: string };
type FeishuAccessError = { errno?: number; errString?: string; errMsg?: string };
type FeishuGlobal = {
  requestAccess?: (options: {
    appID: string;
    scopeList: string[];
    success: (result: FeishuAccessResult) => void;
    fail: (error: FeishuAccessError) => void;
  }) => void;
};

declare global {
  interface Window {
    tt?: FeishuGlobal;
    h5sdk?: { ready: (callback: () => void) => void; error?: (callback: (error: unknown) => void) => void };
  }
}

/** Feishu and Lark put their names in the webview's user agent; the JSSDK itself checks the same. */
export function insideFeishuClient(userAgent = navigator.userAgent): boolean {
  return userAgent.includes("Lark") || userAgent.includes("Feishu");
}

let jssdk: Promise<FeishuGlobal> | null = null;

function loadJssdk(): Promise<FeishuGlobal> {
  jssdk ??= new Promise<FeishuGlobal>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = JSSDK_URL;
    script.async = true;
    const timer = window.setTimeout(() => reject(new Error("飞书 JSSDK 加载超时")), 8_000);
    script.onerror = () => { window.clearTimeout(timer); reject(new Error("飞书 JSSDK 加载失败")); };
    script.onload = () => {
      const ready = window.h5sdk?.ready;
      if (!ready) { window.clearTimeout(timer); reject(new Error("飞书 JSSDK 不可用")); return; }
      ready(() => {
        window.clearTimeout(timer);
        if (window.tt) resolve(window.tt);
        else reject(new Error("飞书 JSSDK 不可用"));
      });
    };
    document.head.appendChild(script);
  });
  jssdk.catch(() => { jssdk = null; });
  return jssdk;
}

function requestCode(tt: FeishuGlobal, appId: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const success = (result: FeishuAccessResult) => {
      if (result.code) resolve(result.code);
      else reject(new Error("飞书没有返回登录授权码"));
    };
    const fail = (error: FeishuAccessError) => reject(new Error(error.errString ?? error.errMsg ?? "飞书拒绝了登录授权"));
    // Feishu 6.9+ (PC and mobile). An older client falls back to the redirect sign-in, which works everywhere.
    if (tt.requestAccess) tt.requestAccess({ appID: appId, scopeList: [], success, fail });
    else reject(new Error("当前飞书版本不支持免登"));
  });
}

/** Signs in with the person already signed in to Feishu; resolves once the session cookie is set. */
export async function signInInsideFeishu(): Promise<void> {
  const { appId } = await request<{ appId: string }>("/auth/feishu/client");
  const code = await requestCode(await loadJssdk(), appId);
  const response = await fetch(endpoint("/auth/feishu/client"), {
    method: "POST",
    credentials: "include",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
  if (!response.ok) {
    let message = `飞书免登失败（HTTP ${response.status}）`;
    try {
      const payload = (await response.json()) as { error?: { message?: string } };
      message = payload.error?.message ?? message;
    } catch { /* keep the status message */ }
    throw new FeishuSignInRefused(response.status, message);
  }
}

/** The site itself refused the person (not provisioned, wrong tenant): retrying another way will not help. */
export class FeishuSignInRefused extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "FeishuSignInRefused";
  }
}

/** Whether the redirect sign-in may run on its own now: once per tab every couple of minutes, so a failure cannot loop. */
export function claimRedirectSignIn(): boolean {
  try {
    const last = Number(sessionStorage.getItem(REDIRECT_ATTEMPT_KEY));
    if (Number.isFinite(last) && Date.now() - last < REDIRECT_RETRY_MS) return false;
    sessionStorage.setItem(REDIRECT_ATTEMPT_KEY, String(Date.now()));
    return true;
  } catch {
    return false;
  }
}
