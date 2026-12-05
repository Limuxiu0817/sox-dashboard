const config = require('./config');

function resolveApiBase() {
  try {
    const device = wx.getDeviceInfo ? wx.getDeviceInfo() : {};
    if (device.platform === 'devtools') return config.localApiBase;
  } catch (err) {}
  return config.productionApiBase;
}

function canUseCloudProxy() {
  try {
    return Boolean(config.useCloudProxy && wx.cloud);
  } catch (err) {
    return false;
  }
}

const useCloudProxy = canUseCloudProxy();
let isDevtools = false;
try {
  const device = wx.getDeviceInfo ? wx.getDeviceInfo() : {};
  isDevtools = device.platform === 'devtools';
} catch (err) {}

App({
  onLaunch() {
    const savedTheme = wx.getStorageSync('zero-point-wave-theme');
    this.globalData.theme = savedTheme === 'light' ? 'light' : 'dark';
    if (!useCloudProxy) return;
    try {
      wx.cloud.init({
        env: config.cloudEnv,
        traceUser: false
      });
    } catch (err) {}
  },
  globalData: {
    apiBase: resolveApiBase(),
    useCloudProxy,
    preferDirectRequest: useCloudProxy && !isDevtools,
    cloudEnv: config.cloudEnv,
    cloudFunctionName: config.cloudFunctionName,
    refreshInterval: useCloudProxy ? config.cloudRefreshInterval : 1000,
    marketPeriod: '',
    theme: 'dark'
  }
});
