import { describe, expect, it } from 'vitest';
import { modelFailure } from '../src/model-failure.js';

describe('model failure reason', () => {
  it('names the HTTP status and the provider explanation', () => {
    expect(modelFailure('yfp-21b5 API error (503): {"error":{"message":"Service temporarily unavailable","type":"api_error"}}')).toEqual({
      status: 503, detail: 'Service temporarily unavailable',
      reason: '模型服务暂时不可用（503），请稍后重试或换用其他模型。服务商说明：Service temporarily unavailable',
    });
    expect(modelFailure('p API error (401): {"message":"Invalid key sk-live-1234567890abcdefghijklmnop"}').reason)
      .toBe('模型服务拒绝了 API 密钥（401），请管理员检查模型配置。服务商说明：Invalid key …');
    expect(modelFailure('p API error (429): rate limited').reason).toBe('模型服务限流或额度不足（429），请稍后重试。服务商说明：rate limited');
    expect(modelFailure('p API error (404): ').reason).toBe('模型服务找不到这个模型（404），请管理员检查模型 ID。');
  });

  it('tells a connection failure apart and falls back for anything else', () => {
    expect(modelFailure('fetch failed').reason).toBe('无法连接模型服务，请检查网络或模型地址。');
    expect(modelFailure(undefined)).toEqual({ status: null, detail: null, reason: '模型执行失败，请稍后重试' });
    expect(modelFailure('something odd').reason).toBe('模型执行失败，请稍后重试');
  });

  it('keeps a long explanation short', () => {
    expect(modelFailure(`p API error (500): ${'x '.repeat(200)}`).detail!.length).toBeLessThanOrEqual(160);
  });
});
