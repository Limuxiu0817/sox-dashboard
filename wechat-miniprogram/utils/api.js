const config = require('../config');

function getGlobalData() {
  const instance = getApp();
  if (!instance) return {};
  if (!instance.globalData) instance.globalData = {};
  return instance.globalData;
}

function normalizePath(url) {
  const raw = String(url || '');
  const base = getGlobalData().apiBase || config.productionApiBase;
  if (raw.startsWith(base)) return raw.slice(base.length) || '/';
  if (raw.startsWith('/')) return raw;
  const match = raw.match(/^https?:\/\/[^/]+(\/.*)$/i);
  return match ? match[1] : raw;
}

function useFastIndexPath(path) {
  const [pathname, query = ''] = path.split('?');
  if (pathname !== '/api/index-kline') return path;
  if (/(?:^|&)fast=/.test(query)) return path;
  return `${path}${query ? '&' : '?'}fast=1`;
}

function isMultiDayIndexKline(url) {
  const [pathname, query = ''] = normalizePath(url).split('?');
  if (pathname !== '/api/index-kline') return false;
  const match = query.match(/(?:^|&)days=([^&]*)/);
  if (!match) return false;
  const days = Number(decodeURIComponent(match[1]));
  return Number.isFinite(days) && days > 1;
}

function requestThroughCloud(options) {
  const task = {
    aborted: false,
    abort() {
      task.aborted = true;
    }
  };
  const globalData = getGlobalData();
  const functionName = globalData.cloudFunctionName || config.cloudFunctionName;

  wx.cloud.callFunction({
    name: functionName,
    data: {
      path: useFastIndexPath(normalizePath(options.url))
    },
    success(res) {
      if (task.aborted) return;
      const result = res.result || {};
      if (!result.ok) {
        if (options.fail) {
          options.fail({ errMsg: result.error || '云端行情读取失败' });
        }
      } else if (options.success) {
        options.success({
          statusCode: result.statusCode || 200,
          data: result.data,
          header: {}
        });
      }
    },
    fail(err) {
      if (task.aborted || !options.fail) return;
      options.fail({ errMsg: err.errMsg || err.message || '云函数请求失败' });
    },
    complete() {
      if (!task.aborted && options.complete) options.complete();
    }
  });

  return task;
}

function requestDirectThenCloud(options) {
  let aborted = false;
  let activeTask = null;
  const task = {
    aborted: false,
    abort() {
      aborted = true;
      task.aborted = true;
      if (activeTask && activeTask.abort) activeTask.abort();
    }
  };
  activeTask = wx.request({
    ...options,
    success(res) {
      if (aborted) return;
      if (options.success) options.success(res);
      if (options.complete) options.complete();
    },
    fail() {
      if (aborted) return;
      activeTask = requestThroughCloud({
        ...options,
        complete() {
          if (!aborted && options.complete) options.complete();
        }
      });
    }
  });
  return task;
}

function request(options) {
  if (isMultiDayIndexKline(options.url)) {
    return wx.request(options);
  }
  if (getGlobalData().useCloudProxy && wx.cloud) {
    if (getGlobalData().preferDirectRequest) {
      return requestDirectThenCloud(options);
    }
    return requestThroughCloud(options);
  }
  return wx.request(options);
}

module.exports = {
  request
};
