import { createRequire } from 'node:module';

const requireFromBackend = createRequire(new URL('../../../packages/backend/package.json', import.meta.url));
const { defaultHttpInstance } = requireFromBackend('@larksuiteoapi/node-sdk');

const configuredBaseUrl = process.env.YFP_TEST_FEISHU_LOOPBACK_BASE_URL;
if (!configuredBaseUrl) throw new Error('YFP_TEST_FEISHU_LOOPBACK_BASE_URL is required by the Worker test preload');
const loopbackBaseUrl = new URL(configuredBaseUrl);
if (loopbackBaseUrl.protocol !== 'http:' || loopbackBaseUrl.hostname !== '127.0.0.1' || !loopbackBaseUrl.port) {
  throw new Error(`Worker test preload requires a loopback HTTP URL, received ${configuredBaseUrl}`);
}

function rewriteToLoopback(config) {
  if (!config.url) throw new Error('Feishu SDK request did not include a URL');
  const requested = new URL(config.url);
  if (requested.protocol !== 'https:' || requested.hostname !== 'open.feishu.cn') {
    throw new Error(`Worker test preload refused non-Feishu SDK URL: ${requested.toString()}`);
  }
  config.baseURL = undefined;
  config.url = new URL(`${requested.pathname}${requested.search}`, loopbackBaseUrl).toString();
  return config;
}

function installLoopbackInterceptor(httpInstance) {
  httpInstance.interceptors.request.use(rewriteToLoopback, undefined, { synchronous: true });
}

const createHttpInstance = defaultHttpInstance.create.bind(defaultHttpInstance);
defaultHttpInstance.create = config => {
  const httpInstance = createHttpInstance(config);
  installLoopbackInterceptor(httpInstance);
  return httpInstance;
};
installLoopbackInterceptor(defaultHttpInstance);
