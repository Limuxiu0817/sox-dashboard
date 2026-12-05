// PM2 进程编排 —— 云服务器上执行 `pm2 start deploy/ecosystem.config.js`
// 覆盖 server.js 里写死的 Windows 本地 Python 路径候选，全部走环境变量。
module.exports = {
  apps: [
    {
      name: 'sox-dashboard',
      script: 'server.js',
      cwd: __dirname.replace(/[\\/]deploy$/, ''),
      exec_mode: 'fork',
      instances: 1,
      node_args: '--max-old-space-size=256',
      watch: false,
      listen_timeout: 10000,
      kill_timeout: 5000,
      max_restarts: 20,
      restart_delay: 4000,
      env: {
        NODE_ENV: 'production',
        PORT: 8787,
        // Active sessions refresh about once per second; the server backs off automatically when closed.
        REFRESH_MS: 1000,
        // 使用部署脚本创建的虚拟环境，确保 futu-api 等依赖可见。
        FUTU_PYTHON: process.env.FUTU_PYTHON || '/opt/sox-dashboard/.venv/bin/python',
        // Futu OpenD 与 server.js 同机，无需改 host
        FUTU_HOST: process.env.FUTU_HOST || '127.0.0.1',
        FUTU_PORT: Number(process.env.FUTU_PORT || 11111),
      },
    },
  ],
};
