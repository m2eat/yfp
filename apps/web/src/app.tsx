import { Suspense, useCallback, useEffect, useState } from "react";
import { createBrowserRouter, Link, Route, RouterProvider, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { Banner, Button, Card, Typography } from "@douyinfe/semi-ui";
import { IconApps, IconFeishuLogo, IconShield } from "@douyinfe/semi-icons";
import type { SessionView } from "@yfp/contracts";

import { api, isApiClientError } from "@/lib/api";
import { getUiRoutes, type UiRouteContribution } from "@/lib/ui-contributions";
import { EmptyPanel, ErrorPanel, LoadingPanel } from "@/components/states";
import { AdministrationRoute, ManagerRoute, WorkspaceShell } from "@/components/workspace";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: true,
    },
  },
});

function LoginScreen() {
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  async function beginLogin() {
    setError(null);
    setStarting(true);
    try {
      await api.beginFeishuLogin();
    } catch (reason) {
      setStarting(false);
      setError(reason instanceof Error ? reason.message : "无法启动飞书授权");
    }
  }

  return (
    <main className="flex min-h-svh items-center justify-center bg-background p-4">
      <Card
        style={{ width: "100%", maxWidth: 440 }}
        bodyStyle={{ padding: 24 }}
        footerStyle={{ padding: "0 24px 24px" }}
        footer={<Button block theme="solid" size="large" icon={<IconFeishuLogo />} loading={starting} onClick={() => void beginLogin()}>
          {starting ? "正在跳转到飞书" : "使用飞书登录"}
        </Button>}
      >
        <div className="flex flex-col gap-5">
          <div className="flex items-center gap-3">
            <span className="flex size-11 items-center justify-center rounded-lg bg-primary text-primary-foreground"><IconApps size="extra-large" /></span>
            <Typography.Title heading={3} style={{ margin: 0 }}>研发协作</Typography.Title>
          </div>
          <Typography.Paragraph type="tertiary" style={{ margin: 0 }}>
            使用组织飞书账号登录，查看任务、记录工作进展，与团队协作。
          </Typography.Paragraph>
          <Banner fullMode={false} closeIcon={null} icon={<IconShield />} title="仅限已授权成员" description="账号需由组织管理员预先开通。若无法登录，请联系管理员确认成员身份与账号状态。" />
          {error ? <div role="alert"><Banner type="danger" fullMode={false} closeIcon={null} title="无法启动飞书登录" description={error} /></div> : null}
        </div>
      </Card>
    </main>
  );
}

function SessionGate() {
  const sessionQuery = useQuery({ queryKey: ["session"], queryFn: api.session, staleTime: 30_000, refetchInterval: 60_000 });
  const refreshSession = useCallback(async () => {
    await sessionQuery.refetch({ throwOnError: true });
  }, [sessionQuery.refetch]);

  useEffect(() => {
    const refresh = () => { void sessionQuery.refetch({ cancelRefetch: false }); };
    const channel = "BroadcastChannel" in window ? new BroadcastChannel("yfp:module-lifecycle") : null;
    channel?.addEventListener("message", refresh);
    window.addEventListener("focus", refresh);
    window.addEventListener("yfp:authorization-changed", refresh);
    window.addEventListener("yfp:modules-changed", refresh);
    return () => {
      channel?.removeEventListener("message", refresh);
      channel?.close();
      window.removeEventListener("focus", refresh);
      window.removeEventListener("yfp:authorization-changed", refresh);
      window.removeEventListener("yfp:modules-changed", refresh);
    };
  }, [sessionQuery.refetch]);

  if (sessionQuery.isPending) {
    return <main className="mx-auto flex min-h-svh max-w-lg items-center p-4"><LoadingPanel rows={4} /></main>;
  }
  if (sessionQuery.isError) {
    if (isApiClientError(sessionQuery.error) && sessionQuery.error.status === 401) {
      return <LoginScreen />;
    }
    return <main className="mx-auto flex min-h-svh max-w-lg items-center p-4"><ErrorPanel error={sessionQuery.error} onRetry={() => sessionQuery.refetch()} title="无法确认会话状态" /></main>;
  }

  const session = sessionQuery.data;
  const scope = `${session.tenant.id}:${session.person.id}:${session.isAdmin}`;
  return <WorkspaceRoutes key={scope} session={session} onRefreshSession={refreshSession} />;
}
function renderRoute(route: UiRouteContribution) {
  const page = route.render();
  if (route.guard === "admin") return <AdministrationRoute>{page}</AdministrationRoute>;
  if (route.guard === "manager") return <ManagerRoute>{page}</ManagerRoute>;
  return page;
}


function WorkspaceRoutes({ session, onRefreshSession }: { session: SessionView; onRefreshSession: () => Promise<void> }) {
  const [workspaceCache] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: true } } }));
  useEffect(() => () => workspaceCache.clear(), [workspaceCache]);
  return (
    <QueryClientProvider client={workspaceCache}>
    <Suspense fallback={<main className="mx-auto max-w-2xl p-6"><LoadingPanel rows={4} /></main>}>
    <Routes>
      <Route element={<WorkspaceShell session={session} onRefreshSession={onRefreshSession} />}>
        {getUiRoutes().map(route => route.index
          ? <Route element={renderRoute(route)} index key={route.id} />
          : <Route element={renderRoute(route)} key={route.id} path={route.path} />)}
        <Route element={<div className="page-layout page-layout--narrow"><EmptyPanel action={<Link to="/">返回首页</Link>} description="该页面不存在或链接已失效。" title="未找到页面" /></div>} path="*" />
      </Route>
    </Routes>
    </Suspense>
    </QueryClientProvider>
  );
}

const router = createBrowserRouter([{ path: "*", element: <SessionGate /> }]);

export function App() {
  return <QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider>;
}
