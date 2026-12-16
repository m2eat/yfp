import { describe, expect, it } from 'vitest';
import { openInFeishu } from '../src/notifications.js';

describe('card links that open inside Feishu', () => {
  it('opens the whole page URL, query included, in the site web app', () => {
    const page = 'https://yfp.example.test/work/ISSUE-12?intent=send-back&version=3';
    const link = new URL(openInFeishu(page, 'cli_test_app'));
    expect(`${link.origin}${link.pathname}`).toBe('https://applink.feishu.cn/client/web_app/open');
    expect(link.searchParams.get('appId')).toBe('cli_test_app');
    expect(link.searchParams.get('lk_target_url')).toBe(page);
    expect(link.search).not.toContain('&intent=');
  });
});
