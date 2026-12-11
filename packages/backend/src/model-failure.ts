const GENERIC = '模型执行失败，请稍后重试';

/** The provider's own explanation from an error body, shortened, with anything shaped like a credential masked. */
function providerDetail(body: string): string | null {
  let text = body.trim();
  try {
    const parsed = JSON.parse(text) as { error?: { message?: unknown } | string; message?: unknown };
    const message = typeof parsed.error === 'object' ? parsed.error?.message : parsed.error ?? parsed.message;
    if (typeof message === 'string') text = message;
  } catch {
    // Not JSON: keep the raw text.
  }
  text = text.replace(/\s+/g, ' ').replace(/[A-Za-z0-9_-]{24,}/g, '…').trim();
  if (!text) return null;
  return text.length > 160 ? `${text.slice(0, 159)}…` : text;
}

/**
 * Why a model call ended in an error, from the error the model client recorded (`<provider> API error (<status>): <body>`
 * for an HTTP error): the status, the provider's explanation, and a reason to show on the run.
 */
export function modelFailure(errorMessage: string | undefined): { status: number | null; detail: string | null; reason: string } {
  // `<provider> API error (<status>): <body>` from our own clients; `<status>: <body>` or `<status> <message>` from the
  // OpenAI-compatible SDK (DeepSeek, Qwen and the like), which would otherwise hide the provider's explanation.
  const match = /API error \((\d{3})\):?\s*([\s\S]*)$/.exec(errorMessage ?? '') ?? /^\s*([1-5]\d{2})(?::\s*|\s+)([\s\S]*)$/.exec(errorMessage ?? '');
  if (!match) {
    const unreachable = /fetch failed|ECONNREFUSED|ENOTFOUND|ECONNRESET|ETIMEDOUT|socket hang up/i.test(errorMessage ?? '');
    return { status: null, detail: null, reason: unreachable ? '无法连接模型服务，请检查网络或模型地址。' : GENERIC };
  }
  const status = Number(match[1]);
  const detail = providerDetail(match[2] ?? '');
  const overflow = /context length|context window|maximum context|too many tokens|tokens? (?:exceed|limit)|prompt is too long/i.test(detail ?? '');
  const what = overflow ? `对话和工具说明超出了模型的上下文长度（${status}），请新建对话或换用上下文更长的模型`
    : status === 401 || status === 403 ? `模型服务拒绝了 API 密钥（${status}），请管理员检查模型配置`
    : status === 404 ? '模型服务找不到这个模型（404），请管理员检查模型 ID'
    : status === 429 ? '模型服务限流或额度不足（429），请稍后重试'
    : status >= 500 ? `模型服务暂时不可用（${status}），请稍后重试或换用其他模型`
    : `模型服务返回错误（${status}）`;
  return { status, detail, reason: detail ? `${what}。服务商说明：${detail}` : `${what}。` };
}
